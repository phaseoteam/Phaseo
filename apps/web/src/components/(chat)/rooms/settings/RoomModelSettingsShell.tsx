import { SimulationSettings } from "../../SimulationSettings";
import { FAKE_PROVIDER_ID } from "../../playground/provider-options";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "@/i18n/react";
import { Logo } from "@/components/Logo";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { ChevronsUpDown, RotateCcw } from "lucide-react";
import type {
	RoomBaseModelSettings,
} from "@/components/(chat)/rooms/useRoomModelSettings";

type RoomModelSettingsShellProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description: string;
	settings: RoomBaseModelSettings;
	modelChoices: Array<{
		id: string;
		label: string;
		orgId: string;
		orgName: string;
	}>;
	selectedModelId?: string | null;
	onModelChange: (modelId: string) => void;
	providerOptions: Array<{ id: string; name: string; logoId?: string }>;
	supportedProvidersForModel?: string[];
	onUpdateBase: (partial: Partial<RoomBaseModelSettings>) => void;
	onReset: () => void;
	children: ReactNode;
};

function normalizeSearchText(value: string): string {
	return value.trim().toLowerCase();
}

function tokenizeSearchText(value: string): string[] {
	return normalizeSearchText(value).split(/\s+/).filter(Boolean);
}

function computeChoiceSearchScore(
	choice: {
		id: string;
		label: string;
		orgId: string;
		orgName: string;
	},
	query: string,
): number {
	const normalizedQuery = normalizeSearchText(query);
	if (!normalizedQuery) return 0;

	const id = choice.id.toLowerCase();
	const label = choice.label.toLowerCase();
	const orgId = choice.orgId.toLowerCase();
	const orgName = choice.orgName.toLowerCase();
	const terms = tokenizeSearchText(normalizedQuery);

	let score = 0;
	if (id === normalizedQuery) score += 2200;
	if (label === normalizedQuery) score += 2000;
	if (id.startsWith(normalizedQuery)) score += 1400;
	if (label.startsWith(normalizedQuery)) score += 1300;
	if (orgName.startsWith(normalizedQuery) || orgId.startsWith(normalizedQuery)) {
		score += 900;
	}
	if (id.includes(normalizedQuery)) score += 760;
	if (label.includes(normalizedQuery)) score += 700;
	if (orgName.includes(normalizedQuery) || orgId.includes(normalizedQuery)) {
		score += 520;
	}

	for (const term of terms) {
		if (id.startsWith(term)) score += 220;
		if (label.startsWith(term)) score += 190;
		if (id.includes(term)) score += 130;
		if (label.includes(term)) score += 120;
		if (orgName.includes(term) || orgId.includes(term)) score += 100;
	}

	return score;
}

export function RoomModelSettingsShell({
	open,
	onOpenChange,
	title,
	description,
	settings,
	modelChoices,
	selectedModelId,
	onModelChange,
	providerOptions,
	supportedProvidersForModel,
	onUpdateBase,
	onReset,
	children,
}: RoomModelSettingsShellProps) {
	const t = useTranslations("Product.chatRooms");
	const tModelPicker = useTranslations("Product.chat.modelPicker");
	const tUi = useTranslations("Common.ui");
	const [modelPickerOpen, setModelPickerOpen] = useState(false);
	const [modelSearchValue, setModelSearchValue] = useState("");
	const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
	const filteredProviderOptions = supportedProvidersForModel
		? providerOptions.filter((provider) =>
				supportedProvidersForModel.includes(provider.id),
			)
		: providerOptions;
	const providerValue = settings.providerId || "auto";
	const selectedProviderLabel =
		providerValue === "auto"
			? tUi("select.autoGateway")
			: (filteredProviderOptions.find(
					(provider) => provider.id === providerValue,
				)?.name ?? (providerValue === FAKE_PROVIDER_ID ? "Provider unavailable" : tUi("select.autoGateway")));
	const groupedModelChoices = useMemo(() => {
		const grouped = new Map<string, typeof modelChoices>();
		for (const choice of modelChoices) {
			const key = choice.orgName || "Other";
			const existing = grouped.get(key);
			if (existing) {
				existing.push(choice);
			} else {
				grouped.set(key, [choice]);
			}
		}
		return Array.from(grouped.entries()).sort(([a], [b]) => a.localeCompare(b));
	}, [modelChoices]);
	const selectedChoice =
		modelChoices.find((choice) => choice.id === selectedModelId) ?? null;
	const normalizedModelSearchValue = useMemo(
		() => normalizeSearchText(modelSearchValue),
		[modelSearchValue],
	);
	const hasModelSearchValue = normalizedModelSearchValue.length > 0;
	const rankedModelChoices = useMemo(() => {
		if (!hasModelSearchValue) return [];
		return modelChoices
			.map((choice) => ({
				choice,
				score: computeChoiceSearchScore(choice, normalizedModelSearchValue),
			}))
			.filter((entry) => entry.score > 0)
			.sort((a, b) => {
				if (b.score !== a.score) return b.score - a.score;
				return a.choice.label.localeCompare(b.choice.label);
			});
	}, [hasModelSearchValue, modelChoices, normalizedModelSearchValue]);

	useEffect(() => {
		if (!modelPickerOpen) {
			setModelSearchValue("");
		}
	}, [modelPickerOpen]);

	return (
		<>
			<Dialog open={open} onOpenChange={onOpenChange}>
				<DialogContent className="max-h-[85vh] overflow-hidden p-4 sm:max-w-xl">
					<DialogHeader>
						<DialogTitle>{title}</DialogTitle>
						<DialogDescription>{description}</DialogDescription>
					</DialogHeader>
					<ScrollArea
						className="max-h-[72vh]"
						viewportClassName="grid gap-3 pr-1"
					>
						<div className="grid gap-3">
							<div className="grid gap-1.5">
								<Label>{t("model")}</Label>
								<Popover
									open={modelPickerOpen}
									onOpenChange={setModelPickerOpen}
								>
									<PopoverTrigger asChild>
										<Button
											type="button"
											variant="outline"
											aria-expanded={modelPickerOpen}
											className="justify-between gap-2"
											disabled={modelChoices.length === 0}
										>
											{selectedChoice ? (
												<span className="flex min-w-0 items-center gap-2">
													<Logo
														id={selectedChoice.orgId}
														alt={selectedChoice.orgName}
														width={16}
														height={16}
														className="shrink-0"
													/>
													<span className="truncate">
														{selectedChoice.label}
													</span>
												</span>
											) : (
												<span className="truncate text-muted-foreground">
													{t("selectModelForRoom")}
												</span>
											)}
											<ChevronsUpDown className="h-4 w-4 shrink-0 opacity-60" />
										</Button>
									</PopoverTrigger>
									<PopoverContent
										align="start"
										className="z-[210] w-[var(--radix-popover-trigger-width)] p-0"
									>
										<Command className="max-h-[55vh]" shouldFilter={false}>
											<CommandInput
													placeholder={t("searchModels")}
												value={modelSearchValue}
												onValueChange={setModelSearchValue}
											/>
											<CommandList>
										<CommandEmpty>{t("noModelsFound")}</CommandEmpty>
												{hasModelSearchValue ? (
													<CommandGroup
										heading={tModelPicker("results", {
											count: rankedModelChoices.length,
										})}
													>
														{rankedModelChoices.map(({ choice }) => (
															<CommandItem
																key={choice.id}
																value={`${choice.orgName} ${choice.label} ${choice.id}`}
																className="h-8"
																onSelect={() => {
																	onModelChange(choice.id);
																	setModelPickerOpen(false);
																}}
															>
																<div className="flex min-w-0 items-center gap-2">
																	<Logo
																		id={choice.orgId}
																		alt={choice.orgName}
																		width={14}
																		height={14}
																		className="shrink-0"
																	/>
																	<span className="truncate text-sm">
																		{choice.label}
																	</span>
																	{selectedModelId === choice.id ? (
																		<Badge
																			variant="secondary"
																			className="h-5 px-1.5 text-[10px]"
																		>
																			{tUi("status.selected")}
																		</Badge>
																	) : null}
																</div>
															</CommandItem>
														))}
													</CommandGroup>
												) : (
													groupedModelChoices.map(([orgName, choices]) => (
														<CommandGroup key={orgName} heading={orgName}>
															{choices.map((choice) => (
																<CommandItem
																	key={choice.id}
																	value={`${choice.orgName} ${choice.label} ${choice.id}`}
																	className="h-8"
																	onSelect={() => {
																		onModelChange(choice.id);
																		setModelPickerOpen(false);
																	}}
																>
																	<div className="flex min-w-0 items-center gap-2">
																		<Logo
																			id={choice.orgId}
																			alt={choice.orgName}
																			width={14}
																			height={14}
																			className="shrink-0"
																		/>
																		<span className="truncate text-sm">
																			{choice.label}
																		</span>
																		{selectedModelId === choice.id ? (
																			<Badge
																				variant="secondary"
																				className="h-5 px-1.5 text-[10px]"
																			>
																				{tUi("status.selected")}
																			</Badge>
																		) : null}
																	</div>
																</CommandItem>
															))}
														</CommandGroup>
													))
												)}
											</CommandList>
										</Command>
									</PopoverContent>
								</Popover>
							</div>
							<div className="grid gap-1.5">
								<Label htmlFor="room-display-name">{t("displayName")}</Label>
								<Input
									id="room-display-name"
									value={settings.displayName}
									onChange={(event) =>
										onUpdateBase({ displayName: event.target.value })
									}
									placeholder={t("optionalAlias")}
								/>
							</div>
							<div className="grid gap-1.5">
								<Label>{t("provider")}</Label>
								<Select
									value={providerValue}
									onValueChange={(value) => onUpdateBase({ providerId: value })}
								>
									<SelectTrigger className="w-full min-w-0">
										<SelectValue
											className="min-w-0"
											placeholder={t("autoGateway")}
										>
											{selectedProviderLabel}
										</SelectValue>
									</SelectTrigger>
									<SelectContent className="max-w-[min(var(--anchor-width),calc(100vw-2rem))]">
										<SelectItem value="auto">
											<div className="flex min-w-0 items-center gap-2">
												<span className="flex h-4 w-4 shrink-0 items-center justify-center">
													<svg
														viewBox="0 0 24 24"
														fill="none"
														className="h-4 w-4"
														stroke="currentColor"
														strokeWidth="2"
													>
														<path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
													</svg>
												</span>
											<span className="truncate">{t("autoGateway")}</span>
											</div>
										</SelectItem>
										{filteredProviderOptions.map((provider) => (
											<SelectItem key={provider.id} value={provider.id}>
												<div className="flex min-w-0 items-center gap-2">
													<Logo
														id={provider.logoId ?? provider.id}
														alt={provider.name}
														width={16}
														height={16}
														className="shrink-0"
													/>
													<span className="truncate">{provider.name}</span>
												</div>
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>
							{providerValue === FAKE_PROVIDER_ID && selectedModelId && (
								<SimulationSettings key={selectedModelId} model={selectedModelId} />
							)}
							<div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
								<div>
									<p className="text-sm font-medium">{t("enabled")}</p>
									<p className="text-xs text-muted-foreground">
										{t("disableModelSends")}
									</p>
								</div>
								<Switch
									checked={settings.enabled}
									onCheckedChange={(checked) => onUpdateBase({ enabled: checked })}
								/>
							</div>
						</div>
						<Separator />
						{children}
						<div className="flex justify-end pt-1">
							<AlertDialog
								open={resetConfirmOpen}
								onOpenChange={setResetConfirmOpen}
							>
								<AlertDialogTrigger asChild>
									<Button variant="outline">
										<RotateCcw className="h-4 w-4" />
										{t("resetModelSettingsButton")}
									</Button>
								</AlertDialogTrigger>
								<AlertDialogContent>
									<AlertDialogHeader>
										<AlertDialogTitle>{t("resetSettings")}</AlertDialogTitle>
										<AlertDialogDescription>
											{t("resetModelSettingsDescription")}
										</AlertDialogDescription>
									</AlertDialogHeader>
									<AlertDialogFooter>
										<AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
										<AlertDialogAction
											onClick={() => {
												onReset();
												setResetConfirmOpen(false);
											}}
										>
											{t("resetSettingsAction")}
										</AlertDialogAction>
									</AlertDialogFooter>
								</AlertDialogContent>
							</AlertDialog>
						</div>
					</ScrollArea>
				</DialogContent>
			</Dialog>
		</>
	);
}
