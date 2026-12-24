import { SimulationSettings } from "./SimulationSettings";
import { FAKE_PROVIDER_ID } from "./playground/provider-options";
import { chatLocalStorage } from "@/lib/chat/userStorage";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "@/i18n/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { getTierFilterMeta } from "@/lib/models/tierFilterStyles";
import { Logo } from "@/components/Logo";
import {
    Accordion,
    AccordionContent,
    AccordionItem,
    AccordionTrigger,
} from "@/components/ui/accordion";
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
import {
    getDefaultFavoriteModelIds,
    groupModelsByReleaseMonth,
    MODEL_SELECTOR_FAVORITES_STORAGE_KEY,
    normalizeFavoriteModelId,
} from "@/components/(chat)/playgroundConfig";
import { REASONING_OPTIONS } from "@/components/(chat)/chatConversationHelpers";
import { estimatePromptTokenCount } from "@/components/(chat)/playground/chat-playground-core";
import type { ReasoningEffortSupport } from "@/components/(chat)/playground/reasoningEffortSupport";
import { getServiceTierLabel, type ServiceTierOption } from "@/components/(chat)/playground/serviceTierSupport";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Slider } from "@/components/ui/slider";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type {
    ChatModelSettings,
    ChatReasoningEffort,
    ChatServiceTier,
} from "@/lib/indexeddb/chats";
import { ArrowLeft, CheckIcon, ChevronRight, RotateCcw, SearchIcon, Star } from "lucide-react";

type ModelSettingsDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    settings: ChatModelSettings;
    selectedModelId?: string | null;
    modelChoices?: Array<{
        id: string;
        label: string;
        orgId: string;
        orgName: string;
        releaseDate?: string | null;
        disabled?: boolean;
    }>;
    modelLabel?: string;
    providerOptions: Array<{ id: string; name: string; logoId?: string }>;
    supportedProvidersForModel?: string[];
    serviceTierOptions?: ServiceTierOption[];
    serviceTier?: ChatServiceTier | null;
    reasoningSupport?: ReasoningEffortSupport | null;
    reasoningEffort?: ChatReasoningEffort | null;
    temperatureValue: number;
    maxTokensValue: number;
    topPValue: number;
    topKValue: number;
    minPValue: number;
    topAValue: number;
    frequencyValue: number;
    presenceValue: number;
    repetitionValue: number;
    onUpdate: (partial: Partial<ChatModelSettings>) => void;
    onUpdateNumber: (key: keyof ChatModelSettings, value: number | null) => void;
    onModelChange?: (modelId: string) => void;
    onReset?: () => void;
    onApplyToAll?: () => void;
    canApplyToAll?: boolean;
};

type SamplingNumberKey =
    | "temperature"
    | "maxOutputTokens"
    | "topP"
    | "topK"
    | "minP"
    | "topA"
    | "frequencyPenalty"
    | "presencePenalty"
    | "repetitionPenalty"
    | "seed";

type TextSettingKey = "displayName" | "systemPrompt";

const TEXT_SETTING_KEYS: TextSettingKey[] = ["displayName", "systemPrompt"];
const TEXT_COMMIT_DELAY_MS = 350;

const SAMPLING_NUMBER_KEYS: SamplingNumberKey[] = [
    "temperature",
    "maxOutputTokens",
    "topP",
    "topK",
    "minP",
    "topA",
    "frequencyPenalty",
    "presencePenalty",
    "repetitionPenalty",
    "seed",
];

function samplingValueToInput(value: number | null | undefined) {
    return typeof value === "number" && Number.isFinite(value)
        ? String(value)
        : "";
}

function samplingDraftFromSettings(settings: ChatModelSettings) {
    return {
        temperature: samplingValueToInput(settings.temperature),
        maxOutputTokens: samplingValueToInput(settings.maxOutputTokens),
        topP: samplingValueToInput(settings.topP),
        topK: samplingValueToInput(settings.topK),
        minP: samplingValueToInput(settings.minP),
        topA: samplingValueToInput(settings.topA),
        frequencyPenalty: samplingValueToInput(settings.frequencyPenalty),
        presencePenalty: samplingValueToInput(settings.presencePenalty),
        repetitionPenalty: samplingValueToInput(settings.repetitionPenalty),
        seed: samplingValueToInput(settings.seed),
    } satisfies Record<SamplingNumberKey, string>;
}

function textDraftFromSettings(settings: ChatModelSettings) {
    return {
        displayName: settings.displayName ?? "",
        systemPrompt: settings.systemPrompt ?? "",
    } satisfies Record<TextSettingKey, string>;
}

export function ModelSettingsDialog({
    open,
    onOpenChange,
    settings,
    selectedModelId,
    modelChoices = [],
    modelLabel,
    providerOptions,
    supportedProvidersForModel,
    serviceTierOptions,
    serviceTier,
    reasoningSupport,
    reasoningEffort,
    temperatureValue,
    maxTokensValue,
    topPValue,
    topKValue,
    minPValue,
    topAValue,
    frequencyValue,
    presenceValue,
    repetitionValue,
    onUpdate,
    onUpdateNumber,
    onModelChange,
    onReset,
    onApplyToAll,
    canApplyToAll = false,
}: ModelSettingsDialogProps) {
    const tUi = useTranslations("Common.ui");
    const tRooms = useTranslations("Product.chatRooms");
    const tRequest = useTranslations("Product.tools.request");
    const tCopy = useTranslations("SettingsUI.chatGaps");
    const tSettings = useTranslations("SettingsUI.strings");
    const format = useDisplayFormatters();
    const reduceMotion = useReducedMotion();
    const [modelPickerOpen, setModelPickerOpen] = useState(false);
    const [modelPickerSearch, setModelPickerSearch] = useState("");
    const [modelPickerListReady, setModelPickerListReady] = useState(false);
    const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
    const [favoriteModelIds, setFavoriteModelIds] = useState<string[]>(() =>
        getDefaultFavoriteModelIds()
    );
    const [samplingDraft, setSamplingDraft] = useState<
        Record<SamplingNumberKey, string>
    >(() => samplingDraftFromSettings(settings));
    const [textDraft, setTextDraft] = useState<Record<TextSettingKey, string>>(
        () => textDraftFromSettings(settings)
    );
    const samplingCommitTimersRef = useRef<
        Partial<Record<SamplingNumberKey, ReturnType<typeof setTimeout>>>
    >({});
    const textCommitTimersRef = useRef<
        Partial<Record<TextSettingKey, ReturnType<typeof setTimeout>>>
    >({});
    const pageTransition = reduceMotion
        ? { duration: 0 }
        : {
              duration: 0.16,
              ease: [0.16, 1, 0.3, 1] as const,
          };
    const parseSamplingDraftValue = useCallback((rawValue: string) => {
        if (rawValue.trim() === "") return null;
        const parsed = Number(rawValue);
        return Number.isFinite(parsed) ? parsed : null;
    }, []);
    const commitSamplingValue = useCallback(
        (key: SamplingNumberKey, rawValue: string) => {
            const timer = samplingCommitTimersRef.current[key];
            if (timer) {
                clearTimeout(timer);
                delete samplingCommitTimersRef.current[key];
            }
            onUpdateNumber(key, parseSamplingDraftValue(rawValue));
        },
        [onUpdateNumber, parseSamplingDraftValue]
    );
    const scheduleSamplingCommit = useCallback(
        (key: SamplingNumberKey, rawValue: string) => {
            const timer = samplingCommitTimersRef.current[key];
            if (timer) {
                clearTimeout(timer);
            }
            samplingCommitTimersRef.current[key] = setTimeout(() => {
                commitSamplingValue(key, rawValue);
            }, 250);
        },
        [commitSamplingValue]
    );
    const updateSamplingDraft = useCallback(
        (key: SamplingNumberKey, rawValue: string) => {
            setSamplingDraft((current) => ({
                ...current,
                [key]: rawValue,
            }));
            scheduleSamplingCommit(key, rawValue);
        },
        [scheduleSamplingCommit]
    );
    const commitTextDraft = useCallback(
        (key: TextSettingKey, value: string) => {
            const timer = textCommitTimersRef.current[key];
            if (timer) {
                clearTimeout(timer);
                delete textCommitTimersRef.current[key];
            }
            if ((settings[key] ?? "") === value) return;
            onUpdate({ [key]: value });
        },
        [onUpdate, settings]
    );
    const scheduleTextCommit = useCallback(
        (key: TextSettingKey, value: string) => {
            const timer = textCommitTimersRef.current[key];
            if (timer) clearTimeout(timer);
            textCommitTimersRef.current[key] = setTimeout(() => {
                startTransition(() => {
                    commitTextDraft(key, value);
                });
            }, TEXT_COMMIT_DELAY_MS);
        },
        [commitTextDraft]
    );
    const updateTextDraft = useCallback(
        (key: TextSettingKey, value: string) => {
            setTextDraft((current) => ({ ...current, [key]: value }));
            scheduleTextCommit(key, value);
        },
        [scheduleTextCommit]
    );
    const flushTextDraft = useCallback(
        (key: TextSettingKey) => {
            commitTextDraft(key, textDraft[key]);
        },
        [commitTextDraft, textDraft]
    );
    const getSamplingSliderValue = useCallback(
        (key: SamplingNumberKey, fallbackValue: number) => {
            const parsed = Number(samplingDraft[key]);
            return Number.isFinite(parsed)
                ? parsed
                : fallbackValue;
        },
        [samplingDraft]
    );
    useEffect(() => {
        setSamplingDraft(samplingDraftFromSettings(settings));
    }, [
        selectedModelId,
        settings.temperature,
        settings.maxOutputTokens,
        settings.topP,
        settings.topK,
        settings.minP,
        settings.topA,
        settings.frequencyPenalty,
        settings.presencePenalty,
        settings.repetitionPenalty,
        settings.seed,
    ]);
    useEffect(() => {
        for (const key of TEXT_SETTING_KEYS) {
            const timer = textCommitTimersRef.current[key];
            if (timer) {
                clearTimeout(timer);
                delete textCommitTimersRef.current[key];
            }
        }
        const nextDraft = textDraftFromSettings(settings);
        setTextDraft((current) =>
            current.displayName === nextDraft.displayName &&
            current.systemPrompt === nextDraft.systemPrompt
                ? current
                : nextDraft
        );
    }, [selectedModelId, settings.displayName, settings.systemPrompt]);
    useEffect(() => {
        return () => {
            for (const key of SAMPLING_NUMBER_KEYS) {
                const timer = samplingCommitTimersRef.current[key];
                if (timer) clearTimeout(timer);
            }

            for (const key of TEXT_SETTING_KEYS) {
                const timer = textCommitTimersRef.current[key];
                if (timer) clearTimeout(timer);
            }
        };
    }, []);
    const handleDialogOpenChange = useCallback(
        (nextOpen: boolean) => {
            if (!nextOpen) {
                for (const key of TEXT_SETTING_KEYS) flushTextDraft(key);
            }
            onOpenChange(nextOpen);
        },
        [flushTextDraft, onOpenChange]
    );
    const filteredProviderOptions = supportedProvidersForModel
        ? providerOptions.filter((provider) =>
              supportedProvidersForModel.includes(provider.id)
          )
        : providerOptions;
    const providerValue =
        settings.providerId === FAKE_PROVIDER_ID ||
        filteredProviderOptions.some((provider) => provider.id === settings.providerId)
            ? settings.providerId
            : "auto";
    const selectedProvider = filteredProviderOptions.find((provider) => provider.id === providerValue);
    const selectedProviderLabel =
        providerValue === "auto"
            ? tUi("select.autoGateway")
            : (selectedProvider?.name ?? "Provider unavailable");
    const reasoningOptions = REASONING_OPTIONS.map((option) => ({
        ...option,
        label: tUi(`requestBuilder.${option.value === "xhigh" ? "extraHigh" : option.value}`),
    }));
    const supportedReasoningOptions = reasoningSupport?.supportedValues.length
        ? reasoningOptions.filter((option) =>
              reasoningSupport.supportedValues.includes(option.value)
          )
        : [];
    const selectedReasoningOption =
        supportedReasoningOptions.find(
            (option) =>
                option.value === (reasoningEffort ?? settings.reasoningEffort)
        );
    const reasoningStateLabel = settings.reasoningEnabled
        ? (selectedReasoningOption?.label ?? tUi("modelSettingsDialog.selectEffort"))
        : tUi("modelSettingsDialog.off");
    const availableServiceTierOptions = serviceTierOptions?.length
        ? serviceTierOptions
        : [{ value: "standard" as const, label: "Standard" }];
    const renderServiceTier = (value: ChatServiceTier, label: string) => {
        const tier = getTierFilterMeta(value);
        const TierIcon = tier.icon;
        return (
            <span className="flex min-w-0 items-center gap-2">
                <TierIcon aria-hidden="true" className={`size-4 shrink-0 ${tier.iconClassName}`} />
                <span className="truncate">{label}</span>
            </span>
        );
    };
    const requestedServiceTier = serviceTier ?? settings.serviceTier ?? "standard";
    const selectedServiceTier = requestedServiceTier;
    const selectedServiceTierAvailable = availableServiceTierOptions.some((option) => option.value === selectedServiceTier);
    const selectedServiceTierLabel =
        availableServiceTierOptions.find(
            (option) => option.value === selectedServiceTier,
        )?.label ?? `${getServiceTierLabel(selectedServiceTier)} (unavailable)`;
    useEffect(() => {
        if (!modelPickerOpen) {
            setModelPickerListReady(false);
            return;
        }
        const rafId = requestAnimationFrame(() => {
            setModelPickerListReady(true);
        });
        return () => {
            cancelAnimationFrame(rafId);
        };
    }, [modelPickerOpen]);
    useEffect(() => {
        const availableFavoriteIds = new Set(
            modelChoices.map((choice) => normalizeFavoriteModelId(choice.id))
        );
        const fallbackIds = getDefaultFavoriteModelIds().filter((id) =>
            availableFavoriteIds.has(id)
        );
        if (typeof window === "undefined") {
            setFavoriteModelIds(fallbackIds);
            return;
        }
        const raw = chatLocalStorage.getItem(
            MODEL_SELECTOR_FAVORITES_STORAGE_KEY
        );
        if (!raw) {
            setFavoriteModelIds(fallbackIds);
            return;
        }
        try {
            const parsed = JSON.parse(raw);
            const next = Array.isArray(parsed)
                ? parsed
                      .map((value) => normalizeFavoriteModelId(String(value)))
                      .filter((id) => availableFavoriteIds.has(id))
                : fallbackIds;
            setFavoriteModelIds(next.length > 0 ? next : fallbackIds);
        } catch {
            setFavoriteModelIds(fallbackIds);
        }
    }, [modelChoices, modelPickerOpen]);
    const normalizedModelChoices = useMemo(() => {
        return modelChoices.map((choice) => ({
            ...choice,
            releaseDate: choice.releaseDate ?? null,
            favoriteId: normalizeFavoriteModelId(choice.id),
        }));
    }, [modelChoices]);
    const filteredModelChoices = useMemo(() => {
        const query = modelPickerSearch.trim().toLowerCase();
        if (!query) return normalizedModelChoices;

        return normalizedModelChoices.filter((choice) =>
            [choice.label, choice.orgName, choice.orgId, choice.id]
                .join(" ")
                .toLowerCase()
                .includes(query)
        );
    }, [normalizedModelChoices, modelPickerSearch]);
    const favoriteModelIdSet = useMemo(
        () => new Set(favoriteModelIds),
        [favoriteModelIds]
    );
    const featuredModelChoices = useMemo(() => {
        const byFavoriteId = new Map(
            filteredModelChoices.map((choice) => [choice.favoriteId, choice])
        );
        return favoriteModelIds
            .map((favoriteId) => byFavoriteId.get(favoriteId))
            .filter((choice): choice is (typeof filteredModelChoices)[number] =>
                Boolean(choice)
            );
    }, [favoriteModelIds, filteredModelChoices]);
    const groupedModelChoices = useMemo(() => {
        const remainingChoices = filteredModelChoices.filter(
            (choice) => !favoriteModelIdSet.has(choice.favoriteId)
        );
        return groupModelsByReleaseMonth(
            remainingChoices,
            (date) => format.dateParts(date, { month: "long", year: "numeric", timeZone: "UTC" }),
        );
    }, [favoriteModelIdSet, filteredModelChoices, format]);
    const modelPickerHasResults =
        featuredModelChoices.length > 0 || groupedModelChoices.length > 0;
    const selectedChoice = useMemo(
        () => modelChoices.find((choice) => choice.id === selectedModelId) ?? null,
        [modelChoices, selectedModelId]
    );

    return (
        <Dialog open={open} onOpenChange={handleDialogOpenChange}>
            <DialogContent
                className={
                    modelPickerOpen
                        ? "w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] sm:w-[calc(100vw-2rem)] sm:max-w-[720px] !top-2 !bottom-2 h-[calc(100dvh-1rem)] !max-h-none !translate-y-0 overflow-hidden p-3 sm:!top-4 sm:!bottom-4 sm:h-[calc(100vh-2rem)] sm:p-4"
                        : "w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] sm:w-[calc(100vw-2rem)] sm:max-w-[720px] max-h-[calc(100dvh-1rem)] sm:max-h-[85vh] overflow-hidden p-3 sm:p-4"
                }
            >
                <div
                    className={
                        modelPickerOpen
                            ? "relative h-full min-h-0 min-w-0 overflow-hidden"
                            : "relative min-w-0 overflow-hidden"
                    }
                >
                <AnimatePresence initial={false} mode="popLayout">
                {modelPickerOpen ? (
                    <motion.div
                        key="model-picker"
                        initial={reduceMotion ? false : { opacity: 0, x: 12 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={
                            reduceMotion
                                ? undefined
                                : { opacity: 0, transition: { duration: 0 } }
                        }
                        transition={pageTransition}
                        className="flex h-full min-h-0 flex-col overflow-hidden"
                    >
                        <div className="mb-3 flex items-center gap-3">
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={tUi("accessibility.backToModelSettings")}
                                onClick={() => {
                                    setModelPickerSearch("");
                                    setModelPickerOpen(false);
                                }}
                                className="shrink-0"
                            >
                                <ArrowLeft className="h-4 w-4" />
                            </Button>
                            <div className="min-w-0">
                                <DialogTitle>{tUi("modelSettingsDialog.chooseModel")}</DialogTitle>
                                <DialogDescription>
                                    {tUi("modelSettingsDialog.chooseModelDescription")}
                                </DialogDescription>
                            </div>
                        </div>
                        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border bg-popover p-1">
                            <div className="p-1 pb-0">
                                <div className="relative">
                                    <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                                    <Input
                                        value={modelPickerSearch}
                                        onChange={(event) =>
                                            setModelPickerSearch(event.target.value)
                                        }
                                placeholder={tUi("accessibility.searchModels")}
                                        className="h-8 rounded-md bg-input/50 pl-8"
                                    />
                                </div>
                            </div>
                            <ScrollArea
                                className="min-h-0 flex-1"
                                viewportClassName="p-3"
                            >
                                {!modelPickerListReady ? (
                                    <div className="py-6 text-center text-sm text-muted-foreground">
                                        {tUi("modelSettingsDialog.loadingModels")}
                                    </div>
                                ) : null}
                                {modelPickerListReady && !modelPickerHasResults ? (
                                    <div className="py-6 text-center text-sm text-muted-foreground">
                                        {tRooms("noModelsFound")}
                                    </div>
                                ) : null}
                                {modelPickerListReady && featuredModelChoices.length > 0 ? (
                                    <div className="pb-3">
                                        <div className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-semibold text-foreground">
                                            <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-500" />
                                            {tUi("modelSettingsDialog.featured")}
                                        </div>
                                        <div className="grid gap-0.5">
                                            {featuredModelChoices.map((choice) => (
                                                <button
                                                    key={choice.id}
                                                    type="button"
                                                    disabled={choice.disabled}
                                                    onClick={() => {
                                                        onModelChange?.(choice.id);
                                                        setModelPickerSearch("");
                                                        setModelPickerOpen(false);
                                                    }}
                                                    className="flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45"
                                                >
                                                    <Logo
                                                        id={choice.orgId}
                                                        alt={choice.orgName}
                                                        width={16}
                                                        height={16}
                                                        className="shrink-0 rounded-none"
                                                    />
                                                    <span className="min-w-0 flex-1 truncate">
                                                        {choice.orgName}: {choice.label}
                                                    </span>
                                                    {choice.id === selectedModelId ? (
                                                        <CheckIcon className="h-4 w-4 shrink-0 text-foreground" />
                                                    ) : (
                                                        <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-500" />
                                                    )}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                ) : null}
                                {modelPickerListReady && groupedModelChoices.map((group) => (
                                    <div key={group.heading} className="pb-2">
                                        <div className="px-2 py-1.5 text-xs font-semibold text-foreground">
                                            {group.heading}
                                        </div>
                                        <div className="grid gap-0.5">
                                            {group.items.map((choice) => (
                                                <button
                                                    key={choice.id}
                                                    type="button"
                                                    disabled={choice.disabled}
                                                    onClick={() => {
                                                        onModelChange?.(choice.id);
                                                        setModelPickerSearch("");
                                                        setModelPickerOpen(false);
                                                    }}
                                                    className="flex min-h-7 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45"
                                                >
                                                    <Logo
                                                        id={choice.orgId}
                                                        alt={choice.orgName}
                                                        width={16}
                                                        height={16}
                                                        className="shrink-0 rounded-none"
                                                    />
                                                    <span className="min-w-0 flex-1 truncate">
                                                        {choice.orgName}: {choice.label}
                                                    </span>
                                                    {choice.id === selectedModelId ? (
                                                        <CheckIcon className="h-4 w-4 shrink-0 text-foreground" />
                                                    ) : null}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                ))}
                            </ScrollArea>
                        </div>
                    </motion.div>
                ) : (
                    <motion.div
                        key="model-settings"
                        initial={reduceMotion ? false : { opacity: 0, x: -12 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={
                            reduceMotion
                                ? undefined
                                : { opacity: 0, transition: { duration: 0 } }
                        }
                        transition={pageTransition}
                        className="min-w-0"
                    >
                <DialogHeader className="mb-3 space-y-1">
                    <DialogTitle>
                        {tUi("actions.modelSettings")}
                        {modelLabel ? ` - ${modelLabel}` : ""}
                    </DialogTitle>
                    <DialogDescription>
                        {tUi("modelSettingsDialog.description")}
                    </DialogDescription>
                </DialogHeader>
                <ScrollArea
                    className="min-w-0 max-h-[calc(100dvh-7rem)] sm:max-h-[75vh]"
                    viewportClassName="grid gap-3 pr-1"
                >
                    <div className="grid gap-2">
                        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                            <div className="grid flex-1 gap-1.5">
                                <Label htmlFor="chat-display-name">{tRooms("displayName")}</Label>
                                <Input
                                    id="chat-display-name"
                                    value={textDraft.displayName}
                                    onChange={(event) =>
                                        updateTextDraft("displayName", event.target.value)
                                    }
                                    onBlur={() => flushTextDraft("displayName")}
                                placeholder={tUi("accessibility.optionalModelAlias")}
                                />
                            </div>
                            <div className="flex items-center justify-between gap-2 sm:justify-end sm:pb-1">
                                <Label htmlFor="enable-model" className="text-sm">
                                    {tUi("chatComposer.enabled")}
                                </Label>
                                <Switch
                                    id="enable-model"
                                    checked={settings.enabled ?? true}
                                    onCheckedChange={(checked) =>
                                        onUpdate({ enabled: checked })
                                    }
                                />
                            </div>
                        </div>
                        <div className="grid gap-1.5">
                            <Label>{tRooms("model")}</Label>
                            <Button
                                type="button"
                                variant="outline"
                                className="h-auto min-h-12 justify-between gap-3 px-3 py-2"
                                disabled={!onModelChange || modelChoices.length === 0}
                                onClick={() => {
                                    setModelPickerSearch("");
                                    setModelPickerOpen(true);
                                }}
                            >
                                <span className="flex min-w-0 items-center gap-2">
                                    {selectedChoice ? (
                                        <Logo
                                            id={selectedChoice.orgId}
                                            alt={selectedChoice.orgName}
                                            width={20}
                                            height={20}
                                            className="shrink-0 rounded-none"
                                        />
                                    ) : null}
                                    <span className="grid min-w-0 text-left">
                                        <span className="truncate text-sm font-medium text-foreground">
                                            {selectedChoice?.label ??
                                                modelLabel ??
                                                tUi("modelSettingsDialog.currentModel")}
                                        </span>
                                        <span className="truncate text-xs text-muted-foreground">
                                            {selectedChoice?.orgName ??
                                                tUi("modelSettingsDialog.chooseModelSettings")}
                                        </span>
                                    </span>
                                </span>
                                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                            </Button>
                        </div>
                        <div className="grid gap-1.5">
                            <div className="flex items-center justify-between gap-2">
                                <Label htmlFor="reasoning-effort">{tUi("modelSettingsDialog.reasoningEffort")}</Label>
                                <span className="text-xs text-muted-foreground">
                                    {reasoningStateLabel}
                                </span>
                            </div>
                            {supportedReasoningOptions.length > 0 ? (
                                <Select
                                    value={selectedReasoningOption?.value}
                                    onValueChange={(value) =>
                                        onUpdate({
                                            reasoningEnabled: true,
                                            reasoningEffort: value as ChatReasoningEffort,
                                        })
                                    }
                                >
                                    <SelectTrigger
                                        id="reasoning-effort"
                                        className="w-full min-w-0"
                                    >
                                        <SelectValue
                                            className="min-w-0"
                                            placeholder={tUi("modelSettingsDialog.selectEffort")}
                                        />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {supportedReasoningOptions.map((option) => (
                                            <SelectItem key={option.value} value={option.value}>
                                                {option.label}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            ) : (
                                <div className="rounded-md border border-border bg-muted/20 px-3 py-2">
                                    <p className="text-xs text-muted-foreground">
                                        {tUi("modelSettingsDialog.noEffortValues")}
                                    </p>
                                </div>
                            )}
                            {reasoningSupport?.defaultValue ? (
                                <p className="text-xs text-muted-foreground">
                                    {tUi("modelSettingsDialog.gatewayDefault")}{" "}
                                    {reasoningOptions.find(
                                        (option) =>
                                            option.value === reasoningSupport.defaultValue,
                                    )?.label ?? reasoningSupport.defaultValue}
                                </p>
                            ) : null}
                        </div>
                        <div className="grid gap-1.5">
                            <Label>{tRooms("provider")}</Label>
                            <Select
                                value={providerValue}
                                onValueChange={(value) =>
                                    onUpdate({ providerId: value })
                                }
                            >
                                <SelectTrigger className="w-full min-w-0">
                                    <SelectValue
                                        className="min-w-0"
                                placeholder={tUi("select.autoGateway")}
                                    >
                                        <span className="flex min-w-0 items-center gap-2">
                                            {selectedProvider && (
                                                <Logo id={selectedProvider.logoId ?? selectedProvider.id} alt={selectedProvider.name} width={16} height={16} className="shrink-0" />
                                            )}
                                            <span className="truncate">{selectedProviderLabel}</span>
                                        </span>
                                    </SelectValue>
                                </SelectTrigger>
                                <SelectContent className="max-w-[min(var(--anchor-width),calc(100vw-2rem))]">
                                    <SelectItem value="auto">
                                        <div className="flex min-w-0 items-center gap-2">
                                            <span className="w-4 h-4 shrink-0 flex items-center justify-center">
                                                <svg
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    className="w-4 h-4"
                                                    stroke="currentColor"
                                                    strokeWidth="2"
                                                >
                                                    <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
                                                </svg>
                                            </span>
                                            <span className="truncate">{tUi("select.autoGateway")}</span>
                                        </div>
                                    </SelectItem>
                                    {filteredProviderOptions.map((provider) => (
                                        <SelectItem
                                            key={provider.id}
                                            value={provider.id}
                                        >
                                            <div className="flex min-w-0 items-center gap-2">
                                                <Logo
                                                    id={provider.logoId ?? provider.id}
                                                    alt={provider.name}
                                                    width={16}
                                                    height={16}
                                                    className="shrink-0"
                                                />
                                                <span className="truncate">
                                                    {provider.name}
                                                </span>
                                            </div>
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        {providerValue === FAKE_PROVIDER_ID && selectedModelId && (
                            <SimulationSettings key={selectedModelId} model={selectedModelId} text />
                        )}
                        <div className="grid gap-1.5">
                            <Label>{tCopy("copyServiceTier")}</Label>
                            <Select
                                value={selectedServiceTier}
                                disabled={availableServiceTierOptions.length <= 1 && selectedServiceTierAvailable}
                                onValueChange={(value) =>
                                    onUpdate({ serviceTier: value as ChatServiceTier })
                                }
                            >
                                <SelectTrigger className="w-full min-w-0">
                                    <SelectValue className="min-w-0">
                                        {renderServiceTier(selectedServiceTier, selectedServiceTierLabel)}
                                    </SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                    {!selectedServiceTierAvailable && (
                                        <SelectItem value={selectedServiceTier} disabled>
                                            {renderServiceTier(selectedServiceTier, selectedServiceTierLabel)}
                                        </SelectItem>
                                    )}
                                    {availableServiceTierOptions.map((option) => (
                                        <SelectItem key={option.value} value={option.value}>
                                            {renderServiceTier(option.value, option.label)}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    </div>
                    <Separator />
                    <div className="grid gap-1.5">
                        <div className="flex items-center justify-between gap-3">
                            <Label htmlFor="system-prompt">{tRooms("systemPrompt")}</Label>
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                ~{format.number(estimatePromptTokenCount(settings.systemPrompt), {
                                    maximumFractionDigits: 0,
                                    notation: "standard",
                                })} {tSettings("tokens")}
                            </span>
                        </div>
                        <Textarea
                            id="system-prompt"
                            value={textDraft.systemPrompt}
                            onChange={(event) =>
                                updateTextDraft("systemPrompt", event.target.value)
                            }
                            onBlur={() => flushTextDraft("systemPrompt")}
                            rows={3}
                        />
                    </div>
                    <div className="grid gap-2">
                        <div className="flex items-center justify-between">
                            <div>
                                <p className="text-sm font-medium">
                                    {tUi("modelSettingsDialog.streamResponses")}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                    {tUi("modelSettingsDialog.streamResponsesDescription")}
                                </p>
                            </div>
                            <Switch
                                checked={settings.stream ?? true}
                                onCheckedChange={(checked) =>
                                    onUpdate({ stream: checked })
                                }
                            />
                        </div>
                    </div>
                    <div className="grid gap-2">
                        <Accordion type="single" collapsible className="w-full">
                            <AccordionItem value="sampling" className="border-b-0">
                                <AccordionTrigger>
                                     <span>{tUi("modelSettingsDialog.samplingParameters")}</span>
                                </AccordionTrigger>
                                <AccordionContent>
                                    <div className="grid min-w-0 gap-3 px-1 pt-2">
                                        <div className="grid gap-2">
                                            <div className="flex items-center justify-between gap-2">
                                                <Label htmlFor="temperature">
                                                     {tUi("chatComposer.temperature")}
                                                </Label>
                                                <Input
                                                    id="temperature"
                                                    className="h-8 w-24"
                                                    type="number"
                                                    step="0.1"
                                                    min="0"
                                                    max="2"
                                                    value={samplingDraft.temperature}
                                                    placeholder="0.7"
                                                    onChange={(event) =>
                                                        updateSamplingDraft(
                                                            "temperature",
                                                            event.target.value
                                                        )
                                                    }
                                                    onBlur={(event) =>
                                                        commitSamplingValue(
                                                            "temperature",
                                                            event.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                            <Slider
                                                className="mx-2 w-[calc(100%-1rem)]"
                                                value={[
                                                    getSamplingSliderValue(
                                                        "temperature",
                                                        temperatureValue
                                                    ),
                                                ]}
                                                min={0}
                                                max={2}
                                                step={0.1}
                                                onValueChange={(value) =>
                                                    setSamplingDraft((current) => ({
                                                        ...current,
                                                        temperature: String(value[0]),
                                                    }))
                                                }
                                                onValueCommit={(value) =>
                                                    commitSamplingValue(
                                                        "temperature",
                                                        String(value[0])
                                                    )
                                                }
                                            />
                                        </div>
                                        <div className="grid gap-2">
                                            <div className="flex items-center justify-between gap-2">
                                                <Label htmlFor="max-output">
                                                     {tRequest("maxOutputTokens")}
                                                </Label>
                                                <Input
                                                    id="max-output"
                                                    className="h-8 w-24"
                                                    type="number"
                                                    min="1"
                                                    value={samplingDraft.maxOutputTokens}
                                                    placeholder="800"
                                                    onChange={(event) =>
                                                        updateSamplingDraft(
                                                            "maxOutputTokens",
                                                            event.target.value
                                                        )
                                                    }
                                                    onBlur={(event) =>
                                                        commitSamplingValue(
                                                            "maxOutputTokens",
                                                            event.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                            <Slider
                                                className="mx-2 w-[calc(100%-1rem)]"
                                                value={[
                                                    getSamplingSliderValue(
                                                        "maxOutputTokens",
                                                        maxTokensValue
                                                    ),
                                                ]}
                                                min={1}
                                                max={4096}
                                                step={1}
                                                onValueChange={(value) =>
                                                    setSamplingDraft((current) => ({
                                                        ...current,
                                                        maxOutputTokens: String(value[0]),
                                                    }))
                                                }
                                                onValueCommit={(value) =>
                                                    commitSamplingValue(
                                                        "maxOutputTokens",
                                                        String(value[0])
                                                    )
                                                }
                                            />
                                        </div>
                                        <div className="grid gap-2">
                                            <div className="flex items-center justify-between gap-2">
                                                 <Label htmlFor="top-p">{tRequest("topP")}</Label>
                                                <Input
                                                    id="top-p"
                                                    className="h-8 w-24"
                                                    type="number"
                                                    step="0.01"
                                                    min="0"
                                                    max="1"
                                                    value={samplingDraft.topP}
                                                    placeholder="1"
                                                    onChange={(event) =>
                                                        updateSamplingDraft(
                                                            "topP",
                                                            event.target.value
                                                        )
                                                    }
                                                    onBlur={(event) =>
                                                        commitSamplingValue(
                                                            "topP",
                                                            event.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                            <Slider
                                                className="mx-2 w-[calc(100%-1rem)]"
                                                value={[
                                                    getSamplingSliderValue(
                                                        "topP",
                                                        topPValue
                                                    ),
                                                ]}
                                                min={0}
                                                max={1}
                                                step={0.01}
                                                onValueChange={(value) =>
                                                    setSamplingDraft((current) => ({
                                                        ...current,
                                                        topP: String(value[0]),
                                                    }))
                                                }
                                                onValueCommit={(value) =>
                                                    commitSamplingValue(
                                                        "topP",
                                                        String(value[0])
                                                    )
                                                }
                                            />
                                        </div>
                                        <div className="grid gap-2">
                                            <div className="flex items-center justify-between gap-2">
                                                 <Label htmlFor="top-k">{tUi("modelSettingsDialog.topK")}</Label>
                                                <Input
                                                    id="top-k"
                                                    className="h-8 w-24"
                                                    type="number"
                                                    min="1"
                                                    value={samplingDraft.topK}
                                                    placeholder="40"
                                                    onChange={(event) =>
                                                        updateSamplingDraft(
                                                            "topK",
                                                            event.target.value
                                                        )
                                                    }
                                                    onBlur={(event) =>
                                                        commitSamplingValue(
                                                            "topK",
                                                            event.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                            <Slider
                                                className="mx-2 w-[calc(100%-1rem)]"
                                                value={[
                                                    getSamplingSliderValue(
                                                        "topK",
                                                        topKValue
                                                    ),
                                                ]}
                                                min={1}
                                                max={200}
                                                step={1}
                                                onValueChange={(value) =>
                                                    setSamplingDraft((current) => ({
                                                        ...current,
                                                        topK: String(value[0]),
                                                    }))
                                                }
                                                onValueCommit={(value) =>
                                                    commitSamplingValue(
                                                        "topK",
                                                        String(value[0])
                                                    )
                                                }
                                            />
                                        </div>
                                        <div className="grid gap-2">
                                            <div className="flex items-center justify-between gap-2">
                                                 <Label htmlFor="min-p">{tUi("modelSettingsDialog.minP")}</Label>
                                                <Input
                                                    id="min-p"
                                                    className="h-8 w-24"
                                                    type="number"
                                                    step="0.01"
                                                    min="0"
                                                    max="1"
                                                    value={samplingDraft.minP}
                                                    placeholder="0"
                                                    onChange={(event) =>
                                                        updateSamplingDraft(
                                                            "minP",
                                                            event.target.value
                                                        )
                                                    }
                                                    onBlur={(event) =>
                                                        commitSamplingValue(
                                                            "minP",
                                                            event.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                            <Slider
                                                className="mx-2 w-[calc(100%-1rem)]"
                                                value={[
                                                    getSamplingSliderValue(
                                                        "minP",
                                                        minPValue
                                                    ),
                                                ]}
                                                min={0}
                                                max={1}
                                                step={0.01}
                                                onValueChange={(value) =>
                                                    setSamplingDraft((current) => ({
                                                        ...current,
                                                        minP: String(value[0]),
                                                    }))
                                                }
                                                onValueCommit={(value) =>
                                                    commitSamplingValue(
                                                        "minP",
                                                        String(value[0])
                                                    )
                                                }
                                            />
                                        </div>
                                        <div className="grid gap-2">
                                            <div className="flex items-center justify-between gap-2">
                                                 <Label htmlFor="top-a">{tUi("modelSettingsDialog.topA")}</Label>
                                                <Input
                                                    id="top-a"
                                                    className="h-8 w-24"
                                                    type="number"
                                                    step="0.01"
                                                    min="0"
                                                    max="1"
                                                    value={samplingDraft.topA}
                                                    placeholder="0"
                                                    onChange={(event) =>
                                                        updateSamplingDraft(
                                                            "topA",
                                                            event.target.value
                                                        )
                                                    }
                                                    onBlur={(event) =>
                                                        commitSamplingValue(
                                                            "topA",
                                                            event.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                            <Slider
                                                className="mx-2 w-[calc(100%-1rem)]"
                                                value={[
                                                    getSamplingSliderValue(
                                                        "topA",
                                                        topAValue
                                                    ),
                                                ]}
                                                min={0}
                                                max={1}
                                                step={0.01}
                                                onValueChange={(value) =>
                                                    setSamplingDraft((current) => ({
                                                        ...current,
                                                        topA: String(value[0]),
                                                    }))
                                                }
                                                onValueCommit={(value) =>
                                                    commitSamplingValue(
                                                        "topA",
                                                        String(value[0])
                                                    )
                                                }
                                            />
                                        </div>
                                        <div className="grid gap-2">
                                            <div className="flex items-center justify-between gap-2">
                                                <Label htmlFor="frequency">
                                                     {tRequest("frequencyPenalty")}
                                                </Label>
                                                <Input
                                                    id="frequency"
                                                    className="h-8 w-24"
                                                    type="number"
                                                    step="0.1"
                                                    min="-2"
                                                    max="2"
                                                    value={samplingDraft.frequencyPenalty}
                                                    placeholder="0"
                                                    onChange={(event) =>
                                                        updateSamplingDraft(
                                                            "frequencyPenalty",
                                                            event.target.value
                                                        )
                                                    }
                                                    onBlur={(event) =>
                                                        commitSamplingValue(
                                                            "frequencyPenalty",
                                                            event.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                            <Slider
                                                className="mx-2 w-[calc(100%-1rem)]"
                                                value={[
                                                    getSamplingSliderValue(
                                                        "frequencyPenalty",
                                                        frequencyValue
                                                    ),
                                                ]}
                                                min={-2}
                                                max={2}
                                                step={0.1}
                                                onValueChange={(value) =>
                                                    setSamplingDraft((current) => ({
                                                        ...current,
                                                        frequencyPenalty: String(value[0]),
                                                    }))
                                                }
                                                onValueCommit={(value) =>
                                                    commitSamplingValue(
                                                        "frequencyPenalty",
                                                        String(value[0])
                                                    )
                                                }
                                            />
                                        </div>
                                        <div className="grid gap-2">
                                            <div className="flex items-center justify-between gap-2">
                                                <Label htmlFor="presence">
                                                     {tRequest("presencePenalty")}
                                                </Label>
                                                <Input
                                                    id="presence"
                                                    className="h-8 w-24"
                                                    type="number"
                                                    step="0.1"
                                                    min="-2"
                                                    max="2"
                                                    value={samplingDraft.presencePenalty}
                                                    placeholder="0"
                                                    onChange={(event) =>
                                                        updateSamplingDraft(
                                                            "presencePenalty",
                                                            event.target.value
                                                        )
                                                    }
                                                    onBlur={(event) =>
                                                        commitSamplingValue(
                                                            "presencePenalty",
                                                            event.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                            <Slider
                                                className="mx-2 w-[calc(100%-1rem)]"
                                                value={[
                                                    getSamplingSliderValue(
                                                        "presencePenalty",
                                                        presenceValue
                                                    ),
                                                ]}
                                                min={-2}
                                                max={2}
                                                step={0.1}
                                                onValueChange={(value) =>
                                                    setSamplingDraft((current) => ({
                                                        ...current,
                                                        presencePenalty: String(value[0]),
                                                    }))
                                                }
                                                onValueCommit={(value) =>
                                                    commitSamplingValue(
                                                        "presencePenalty",
                                                        String(value[0])
                                                    )
                                                }
                                            />
                                        </div>
                                        <div className="grid gap-2">
                                            <div className="flex items-center justify-between gap-2">
                                                <Label htmlFor="repetition">
                                                     {tUi("modelSettingsDialog.repetitionPenalty")}
                                                </Label>
                                                <Input
                                                    id="repetition"
                                                    className="h-8 w-24"
                                                    type="number"
                                                    step="0.1"
                                                    min="0"
                                                    max="2"
                                                    value={samplingDraft.repetitionPenalty}
                                                    placeholder="1"
                                                    onChange={(event) =>
                                                        updateSamplingDraft(
                                                            "repetitionPenalty",
                                                            event.target.value
                                                        )
                                                    }
                                                    onBlur={(event) =>
                                                        commitSamplingValue(
                                                            "repetitionPenalty",
                                                            event.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                            <Slider
                                                className="mx-2 w-[calc(100%-1rem)]"
                                                value={[
                                                    getSamplingSliderValue(
                                                        "repetitionPenalty",
                                                        repetitionValue
                                                    ),
                                                ]}
                                                min={0}
                                                max={2}
                                                step={0.1}
                                                onValueChange={(value) =>
                                                    setSamplingDraft((current) => ({
                                                        ...current,
                                                        repetitionPenalty: String(value[0]),
                                                    }))
                                                }
                                                onValueCommit={(value) =>
                                                    commitSamplingValue(
                                                        "repetitionPenalty",
                                                        String(value[0])
                                                    )
                                                }
                                            />
                                        </div>
                                        <div className="grid gap-2">
                                            <div className="flex items-center justify-between gap-2">
                                                 <Label htmlFor="seed">{tRequest("seed")}</Label>
                                                <Input
                                                    id="seed"
                                                    className="h-8 w-24"
                                                    type="number"
                                                    value={samplingDraft.seed}
                                                    placeholder={tUi("requestBuilder.auto")}
                                                    onChange={(event) =>
                                                        updateSamplingDraft(
                                                            "seed",
                                                            event.target.value
                                                        )
                                                    }
                                                    onBlur={(event) =>
                                                        commitSamplingValue(
                                                            "seed",
                                                            event.target.value
                                                        )
                                                    }
                                                />
                                            </div>
                                        </div>
                                    </div>
                                </AccordionContent>
                            </AccordionItem>
                        </Accordion>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                        <AlertDialog
                            open={resetConfirmOpen}
                            onOpenChange={setResetConfirmOpen}
                        >
                            <AlertDialogTrigger asChild>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={!onReset}
                                >
                                    <RotateCcw className="h-4 w-4" />
                                    {tUi("modelSettingsDialog.reset")}
                                </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                                <AlertDialogHeader>
                                <AlertDialogTitle>{tUi("modelSettingsDialog.resetConfirmTitle")}</AlertDialogTitle>
                                <AlertDialogDescription>
                                    {tUi("modelSettingsDialog.resetConfirmDescription")}
                                </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                    <AlertDialogCancel>{tRooms("cancel")}</AlertDialogCancel>
                                    <AlertDialogAction
                                        onClick={() => {
                                            onReset?.();
                                            setResetConfirmOpen(false);
                                        }}
                                    >
                                        {tRooms("resetSettings")}
                                    </AlertDialogAction>
                                </AlertDialogFooter>
                            </AlertDialogContent>
                        </AlertDialog>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={onApplyToAll}
                            disabled={!canApplyToAll}
                        >
                            {tUi("modelSettingsDialog.applyToAll")}
                        </Button>
                    </div>
                    </ScrollArea>
                    </motion.div>
                )}
                </AnimatePresence>
                </div>
            </DialogContent>
        </Dialog>
    );
}
