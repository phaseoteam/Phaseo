import { FAKE_PROVIDER_ID } from "./playground/provider-options";
import { chatLocalStorage } from "@/lib/chat/userStorage";
import Link from "@/components/link";
import { useTranslations } from "@/i18n/react";
import { localizedWorkspacePolicyReason } from "@/i18n/workspace-policy-messages";
import { hiddenModelsMatching, MODEL_ACCESS_RULES_HREF } from "@/lib/chat/modelAccess";
import { useChatModelAccess } from "@/components/(chat)/ChatModelAccessContext";

import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	type KeyboardEvent,
} from "react";
import {
	ModelSelector,
	ModelSelectorContent,
	ModelSelectorEmpty,
	ModelSelectorGroup,
	ModelSelectorInput,
	ModelSelectorItem,
	ModelSelectorList,
	ModelSelectorTrigger,
} from "@/components/ai-elements/model-selector";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	Popover,
	PopoverContent,
	PopoverHeader,
	PopoverTitle,
	PopoverTrigger,
} from "@/components/ui/popover";
import { ColorPicker } from "@/components/ui/color-picker";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useSidebar } from "@/components/ui/sidebar";
import { Logo } from "@/components/Logo";
import { RoomSdkExport } from "@/components/(chat)/RoomSdkExport";
import { sdkRequestFromTextThread } from "@/components/(chat)/chatSdkRequest";
import { ChatShortcutReference } from "@/components/(chat)/ChatShortcutReference";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import {
	getNextVirtualizedModelCatalogItemKey,
	keepSearchTextKeys,
	useVirtualizedModelCatalogInput,
	VirtualizedModelCatalog,
	type VirtualizedModelCatalogSection,
} from "@/components/(chat)/VirtualizedModelCatalog";
import { isChatModelRowDisabled } from "@/components/(chat)/chat-model-selection";
import {
	compareByReleaseDateDesc,
	groupModelsByReleaseMonth,
	getDefaultFavoriteModelIds,
	MODEL_SELECTOR_FAVORITES_STORAGE_KEY,
	normalizeFavoriteModelId,
} from "@/components/(chat)/playgroundConfig";
import { cn } from "@/lib/utils";
import type {
	ChatApiTarget,
	ChatResponseLayout,
	NewChatModelPreference,
} from "@/components/(chat)/playground/chat-playground-core";
import {
	LOCAL_CHAT_API_BASE_URL,
	resolveChatApiBaseUrl,
	STAGING_CHAT_API_BASE_URL,
} from "@/components/(chat)/playground/chat-playground-core";
import { BASE_URL } from "@/components/(data)/model/quickstart/config";
import type {
	ChatModelSettings,
	ChatThread,
	UnifiedChatEndpoint,
} from "@/lib/indexeddb/chats";
import {
	ArrowLeft,
	ArrowRight,
	ChevronsLeft,
	ChevronDown,
	Check,
	CircleCheck,
	CircleQuestionMark,
	Columns2,
	Database,
	PanelLeftClose,
	PanelLeftOpen,
	PanelsTopLeft,
	Keyboard,
	List,
	MessageCircleDashed,
	Paintbrush,
	Plus,
	Power,
	PowerOff,
	Settings,
	Settings2,
	Shield,
	ShieldCheck,
	Star,
	Trash2,
	X,
} from "lucide-react";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";

type ModelOption = {
	modelId: string;
	orgId: string;
	orgName: string;
	label: string;
	capabilityEndpoints: UnifiedChatEndpoint[];
	providerIds: string[];
	providerNames: string[];
	providerAvailability: Record<string, boolean>;
	releaseDate: string | null;
	gatewayStatus: "active" | "inactive";
	chatBlockedReasons: Array<{ source: "workspace" | "guardrail"; label: string; settingsHref: string }>;
};

type ModelOptions = {
	active: ModelOption[];
	comingSoon: ModelOption[];
};

const getModelOptionKey = (option: ModelOption) => option.modelId;

type PersonalizationSettings = {
	name: string;
	role: string;
	notes: string;
	accentColor: string;
};

const ACCENT_COLORS = [
	{ label: "Charcoal", value: "#111111" },
	{ label: "Slate", value: "#334155" },
	{ label: "Indigo", value: "#4338ca" },
	{ label: "Emerald", value: "#047857" },
	{ label: "Cyan", value: "#0e7490" },
	{ label: "Orange", value: "#c2410c" },
	{ label: "Rose", value: "#be123c" },
	{ label: "Amber", value: "#b45309" },
];

const CUSTOM_ACCENT_SELECT_VALUE = "custom";
const DEFAULT_CUSTOM_ACCENT_COLOR = "#2563eb";
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const CUSTOM_API_SELECT_VALUE = "custom";

type ChatSettingsTab =
	| "personalization"
	| "data-controls"
	| "shortcuts"
	| "admin";

function ChatSettingsTabIcon({ tab }: { tab: ChatSettingsTab }) {
	const Icon =
		tab === "personalization"
			? Paintbrush
			: tab === "data-controls"
				? Database
				: tab === "shortcuts"
					? Keyboard
					: Shield;

	return <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />;
}

function normalizeHexColor(value: string) {
	const trimmedValue = value.trim();
	const prefixedValue = trimmedValue.startsWith("#")
		? trimmedValue
		: `#${trimmedValue}`;

	if (!HEX_COLOR_PATTERN.test(prefixedValue)) {
		return null;
	}

	return prefixedValue.toLowerCase();
}

function isPresetAccentColorValue(value: string) {
	return ACCENT_COLORS.some((color) => color.value === value);
}

function AccentColorSwatch({
	color,
	unknown = false,
	className,
}: {
	color?: string;
	unknown?: boolean;
	className?: string;
}) {
	return (
		<span
			className={cn(
				"inline-flex h-4 w-4 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border",
				unknown && "bg-muted text-muted-foreground",
				className,
			)}
			style={{
				background: unknown ? undefined : color,
			}}
		>
			{unknown ? (
				<CircleQuestionMark className="h-3 w-3" strokeWidth={2.25} />
			) : null}
		</span>
	);
}

type ChatCapabilityTranslationKey =
	| "text"
	| "image"
	| "video"
	| "audio"
	| "transcription"
	| "translation"
	| "moderation"
	| "embeddings";

const CAPABILITY_MESSAGE_KEYS: Record<
	UnifiedChatEndpoint,
	ChatCapabilityTranslationKey
> = {
	responses: "text",
	"images.generations": "image",
	"video.generation": "video",
	"audio.speech": "audio",
	"audio.transcription": "transcription",
	"audio.translation": "translation",
	moderations: "moderation",
	embeddings: "embeddings",
};

const getModelBadgeProps = (suffix: string) => {
	switch (suffix) {
		case "free":
			return {
				variant: "secondary" as const,
				className:
					"text-xs shrink-0 bg-green-200 text-green-900 border-green-400 dark:bg-green-800 dark:text-green-100 dark:border-green-600 font-normal px-1 py-0",
			};
		case "new":
			return {
				variant: "secondary" as const,
				className:
					"text-xs shrink-0 bg-blue-200 text-blue-900 border-blue-400 dark:bg-blue-800 dark:text-blue-100 dark:border-blue-600 font-normal px-1 py-0",
			};
		default:
			return {
				variant: "outline" as const,
				className: "text-xs shrink-0 font-normal px-1.5 py-0.5",
			};
	}
};

const isNewModel = (releaseDate: string | null): boolean => {
	if (!releaseDate) return false;
	const release = new Date(releaseDate);
	const now = new Date();
	const twoWeeksAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
	return release >= twoWeeksAgo;
};

type ChatHeaderProps = {
	activeThread: ChatThread | null;
	modelOptions: ModelOptions;
	modelPickerOpen: boolean;
	onModelPickerOpenChange: (open: boolean) => void;
	onUpdateModel: (modelId: string) => void;
	temporaryMode: boolean;
	onToggleTemporaryMode: () => void;
	onInteractiveAnswersChange?: (enabled: boolean) => void;
	interactiveAnswersDisabled?: boolean;
	onOpenModelSettings: () => void;
	settingsOpen: boolean;
	onSettingsOpenChange: (open: boolean) => void;
	apiTarget: ChatApiTarget;
	onApiTargetChange: (value: ChatApiTarget) => void;
	baseUrl: string;
	onBaseUrlChange: (value: string) => void;
	onSaveSettings: () => void;
	personalization: PersonalizationSettings;
	onPersonalizationChange: (next: PersonalizationSettings) => void;
	newChatModelPreference: NewChatModelPreference;
	onNewChatModelPreferenceChange: (value: NewChatModelPreference) => void;
	onExportChats: () => void;
	isAdmin: boolean;
	debugEnabled: boolean;
	onDebugChange: (value: boolean) => void;
	responseLayout: ChatResponseLayout;
	onResponseLayoutChange: (value: ChatResponseLayout) => void;
	allowModelCompare?: boolean;
	compareModelIds?: string[];
	onCompareModelIdsChange?: (ids: string[]) => void;
	onSelectedModelOrderChange?: (ids: string[]) => void;
	onRemoveModel?: (modelId: string) => void;
	onRemoveAllModels?: () => void;
	onOpenModelSettingsForModel?: (modelId: string) => void;
	onUpdateModelSettingsForModel?: (
		modelId: string,
		partial: Partial<ChatModelSettings>,
	) => void;
	modelDisplayNameById?: Record<string, string>;
	modelEnabledById?: Record<string, boolean>;
	modelCapabilitiesById?: Record<string, UnifiedChatEndpoint[]>;
	modelSupportsAudioInputById?: Record<string, boolean>;
	requiredCapability?: UnifiedChatEndpoint | null;
	requireAudioInput?: boolean;
};

function getOrgId(modelId: string) {
	const [org] = modelId.split("/");
	return org || "phaseo";
}

export function ChatHeader({
	activeThread,
	modelOptions,
	modelPickerOpen,
	onModelPickerOpenChange,
	onUpdateModel,
	temporaryMode,
	onToggleTemporaryMode,
	onInteractiveAnswersChange,
	interactiveAnswersDisabled = false,
	onOpenModelSettings,
	settingsOpen,
	onSettingsOpenChange,
	apiTarget,
	onApiTargetChange,
	baseUrl,
	onBaseUrlChange,
	onSaveSettings,
	personalization,
	onPersonalizationChange,
	newChatModelPreference,
	onNewChatModelPreferenceChange,
	onExportChats,
	isAdmin,
	debugEnabled,
	onDebugChange,
	responseLayout,
	onResponseLayoutChange,
	allowModelCompare = false,
	compareModelIds = [],
	onCompareModelIdsChange,
	onSelectedModelOrderChange,
	onRemoveModel,
	onRemoveAllModels,
	onOpenModelSettingsForModel,
	onUpdateModelSettingsForModel,
	modelDisplayNameById,
	modelEnabledById,
	modelCapabilitiesById,
	modelSupportsAudioInputById,
	requiredCapability = null,
	requireAudioInput = false,
}: ChatHeaderProps) {
	const tUi = useTranslations("Common.ui");
	const tChat = useTranslations("Product.chat");
	const tModelPicker = useTranslations("Product.chat.modelPicker");
	const tCopy = useTranslations("SettingsUI.chatGaps");
	const tPolicy = useTranslations("Common.ui.localisationGaps");
	const tRooms = useTranslations("Product.chatRooms");
	const settingsTabLabels = {
		personalization: tUi("chatSettings.personalization"),
		"data-controls": tUi("chatSettings.dataControls"),
		shortcuts: tUi("chatSettings.shortcuts"),
		admin: tUi("chatSettings.admin"),
	} satisfies Record<ChatSettingsTab, string>;
	const format = useDisplayFormatters();
	const { toggleSidebar, state: sidebarState } = useSidebar();
	const [settingsTab, setSettingsTab] = useState<ChatSettingsTab>(
		"personalization",
	);
	const [modelSearchValue, setModelSearchValue] = useState("");
	const [activeBrowseModelId, setActiveBrowseModelId] = useState<string | null>(
		null,
	);
	const modelSearchInputRef = useRef<HTMLInputElement | null>(null);
	const modelCatalogListboxId = useId();
	const modelPickerModifierClickRef = useRef<{
		modelId: string;
		keepPickerOpen: boolean;
	} | null>(null);
	const [quickFilters, setQuickFilters] = useState({
		free: false,
		new: false,
		hideUnavailable: false,
	});
	const [favoriteModelIdSet, setFavoriteModelIdSet] = useState<Set<string>>(
		() => new Set(getDefaultFavoriteModelIds()),
	);
	const [importResult, setImportResult] = useState<{
		message: string;
		type: "success" | "error" | "info";
	} | null>(null);
	const [accentSelectValueOverride, setAccentSelectValueOverride] = useState<
		string | null
	>(null);
	const [apiTargetValueOverride, setApiTargetValueOverride] = useState<
		string | null
	>(null);
	const [customAccentDraft, setCustomAccentDraft] = useState(
		() => {
			const normalizedAccentColor = normalizeHexColor(
				personalization.accentColor,
			);

			if (
				normalizedAccentColor &&
				!isPresetAccentColorValue(normalizedAccentColor)
			) {
				return normalizedAccentColor;
			}

			return "";
		},
	);
	const selectedPresetAccentColor = useMemo(
		() =>
			ACCENT_COLORS.find(
				(color) => color.value === personalization.accentColor,
		),
		[personalization.accentColor],
	);
	const isCustomAccentColor = !selectedPresetAccentColor;
	const customAccentColor = normalizeHexColor(customAccentDraft);
	const customAccentPickerValue =
		customAccentColor ?? DEFAULT_CUSTOM_ACCENT_COLOR;
	const selectedAccentSelectValue =
		accentSelectValueOverride ??
		selectedPresetAccentColor?.value ??
		CUSTOM_ACCENT_SELECT_VALUE;
	const isCustomAccentSelected =
		selectedAccentSelectValue === CUSTOM_ACCENT_SELECT_VALUE;
	const selectedAccentColor = isCustomAccentSelected
		? {
				label: tUi("select.custom"),
				value: customAccentColor,
			}
		: selectedPresetAccentColor;
	const customBaseUrl = baseUrl.trim();
	const effectiveBaseUrl =
		apiTarget === "default"
			? tChat("apiTarget.serverDefault")
			: apiTarget === "staging"
				? STAGING_CHAT_API_BASE_URL || tChat("apiTarget.stagingUnavailable")
				: apiTarget === "local"
					? LOCAL_CHAT_API_BASE_URL
					: apiTarget === "custom" && customBaseUrl
						? customBaseUrl
						: BASE_URL;
	const apiTargetValue = apiTargetValueOverride ?? apiTarget;
	const sdkRequest = useMemo(
		() => sdkRequestFromTextThread(activeThread, resolveChatApiBaseUrl(apiTarget, baseUrl)),
		[activeThread, apiTarget, baseUrl],
	);
	useEffect(() => {
		const isPresetAccentColor = ACCENT_COLORS.some(
			(color) => color.value === personalization.accentColor,
		);

		if (!isPresetAccentColor) {
			setCustomAccentDraft(personalization.accentColor);
		}
	}, [personalization.accentColor]);
	const handleAccentColorChange = (accentColor: string) => {
		onPersonalizationChange({
			...personalization,
			accentColor,
		});
	};
	const handleAccentSelectValueChange = (value: string) => {
		if (value === CUSTOM_ACCENT_SELECT_VALUE) {
			setAccentSelectValueOverride(CUSTOM_ACCENT_SELECT_VALUE);
			const normalizedValue = normalizeHexColor(customAccentDraft);

			if (normalizedValue && !isPresetAccentColorValue(normalizedValue)) {
				handleAccentColorChange(normalizedValue);
			}
			return;
		}

		setAccentSelectValueOverride(null);
		handleAccentColorChange(value);
	};
	const handleCustomAccentDraftChange = (value: string) => {
		setCustomAccentDraft(value);
		const normalizedValue = normalizeHexColor(value);

		if (!normalizedValue) {
			return;
		}

		handleAccentColorChange(normalizedValue);
	};
	const toggleQuickFilter = (key: keyof typeof quickFilters) => {
		setQuickFilters((prev) => ({ ...prev, [key]: !prev[key] }));
	};
	const optionMatchesQuickFilters = useCallback(
		(option: ModelOption) => {
			if (quickFilters.hideUnavailable) {
				const capabilityEndpoints =
					modelCapabilitiesById?.[option.modelId] ?? ["responses"];
				const capabilityCompatible =
					(!requiredCapability ||
						capabilityEndpoints.includes(requiredCapability)) &&
					(!requireAudioInput ||
						modelSupportsAudioInputById?.[option.modelId] === true);
				if (
					isChatModelRowDisabled(option, {
						capabilityCompatible,
						withComingSoonBadge: option.gatewayStatus === "inactive",
					})
				) {
					return false;
				}
			}
			if (quickFilters.free && !option.modelId.endsWith(":free")) {
				return false;
			}
			if (quickFilters.new && !isNewModel(option.releaseDate)) {
				return false;
			}
			return true;
		},
		[
			quickFilters.free,
			quickFilters.new,
			quickFilters.hideUnavailable,
			modelCapabilitiesById,
			modelSupportsAudioInputById,
			requiredCapability,
			requireAudioInput,
		]
	);
	const filteredActive = useMemo(
		() => modelOptions.active.filter(optionMatchesQuickFilters),
		[modelOptions.active, optionMatchesQuickFilters]
	);
	const filteredComingSoonEntries = useMemo(
		() => modelOptions.comingSoon.filter(optionMatchesQuickFilters),
		[modelOptions.comingSoon, optionMatchesQuickFilters]
	);
	const favoriteModelIds = useMemo(
		() => Array.from(favoriteModelIdSet),
		[favoriteModelIdSet],
	);
	const favoriteActiveOptions = useMemo(
		() => {
			const byId = new Map(
				filteredActive.map((option) => [
					normalizeFavoriteModelId(option.modelId),
					option,
				]),
			);
			return favoriteModelIds
				.map((favoriteModelId) => byId.get(favoriteModelId))
				.filter((option): option is ModelOption => Boolean(option));
		},
		[filteredActive, favoriteModelIds],
	);
	const groupedActiveOptions = useMemo(
		() =>
			groupModelsByReleaseMonth(
				filteredActive.filter(
					(option) =>
						!favoriteModelIdSet.has(normalizeFavoriteModelId(option.modelId)),
				),
				(date) => format.dateParts(date, { month: "long", year: "numeric", timeZone: "UTC" }),
			),
		[filteredActive, favoriteModelIdSet, format],
	);
	const groupedComingSoonOptions = useMemo(
		() => groupModelsByReleaseMonth(
			filteredComingSoonEntries,
			(date) => format.dateParts(date, { month: "long", year: "numeric", timeZone: "UTC" }),
		),
		[filteredComingSoonEntries, format],
	);
	const virtualizedModelSections = useMemo<
		VirtualizedModelCatalogSection<ModelOption>[]
	>(() => {
		const activeSections: VirtualizedModelCatalogSection<ModelOption>[] = [
			...(favoriteActiveOptions.length > 0
				? [
						{
							key: "favorites",
							heading: tModelPicker("favorites"),
							items: favoriteActiveOptions,
						},
					]
				: []),
			...groupedActiveOptions.map((group, index) => ({
				key: `active-${group.heading}-${index}`,
				heading: group.heading,
				items: group.items,
			})),
		];
		const comingSoonSections = groupedComingSoonOptions.map((group, index) => ({
			key: `coming-soon-${group.heading}-${index}`,
				heading: tModelPicker("comingSoonGroup", { month: group.heading }),
			items: group.items,
			separatorBefore: index === 0,
		}));
		return [...activeSections, ...comingSoonSections];
	}, [favoriteActiveOptions, groupedActiveOptions, groupedComingSoonOptions, tModelPicker]);
	const allModelOptions = useMemo(
		() => [
			...filteredActive,
			...filteredComingSoonEntries,
		],
		[filteredActive, filteredComingSoonEntries]
	);
	const uniqueModelOptions = useMemo(() => {
		const byId = new Map<string, ModelOption>();
		for (const option of allModelOptions) {
			const existing = byId.get(option.modelId);
			if (!existing) {
				byId.set(option.modelId, {
					...option,
					capabilityEndpoints: [...option.capabilityEndpoints],
					providerIds: [...option.providerIds],
					providerNames: [...option.providerNames],
					providerAvailability: { ...option.providerAvailability },
				});
				continue;
			}
			for (const endpoint of option.capabilityEndpoints) {
				if (!existing.capabilityEndpoints.includes(endpoint)) {
					existing.capabilityEndpoints.push(endpoint);
				}
			}
			for (const providerId of option.providerIds) {
				if (!existing.providerIds.includes(providerId)) {
					existing.providerIds.push(providerId);
				}
			}
			for (const providerName of option.providerNames) {
				if (!existing.providerNames.includes(providerName)) {
					existing.providerNames.push(providerName);
				}
			}
			for (const [providerId, isAvailable] of Object.entries(
				option.providerAvailability,
			)) {
				existing.providerAvailability[providerId] =
					Boolean(existing.providerAvailability[providerId]) || Boolean(isAvailable);
			}
			if (
				existing.gatewayStatus !== "active" &&
				option.gatewayStatus === "active"
			) {
				existing.gatewayStatus = "active";
			}
			if (!existing.releaseDate && option.releaseDate) {
				existing.releaseDate = option.releaseDate;
			}
		}
		return Array.from(byId.values());
	}, [allModelOptions]);
	const modelOptionById = useMemo(
		() => new Map(uniqueModelOptions.map((option) => [option.modelId, option])),
		[uniqueModelOptions],
	);
	useEffect(() => {
		if (typeof window === "undefined") return;
		const availableFavoriteIds = new Set(
			uniqueModelOptions.map((option) => normalizeFavoriteModelId(option.modelId)),
		);
		const raw = chatLocalStorage.getItem(
			MODEL_SELECTOR_FAVORITES_STORAGE_KEY,
		);
		if (!raw) {
			setFavoriteModelIdSet(
				new Set(
					getDefaultFavoriteModelIds().filter((id) =>
						availableFavoriteIds.has(id),
					),
				),
			);
			return;
		}
		try {
			const parsed = JSON.parse(raw);
			const next = Array.isArray(parsed)
				? parsed
						.map((value) => normalizeFavoriteModelId(String(value)))
						.filter((id) => availableFavoriteIds.has(id))
				: [];
			setFavoriteModelIdSet(new Set(next));
		} catch {
			setFavoriteModelIdSet(
				new Set(
					getDefaultFavoriteModelIds().filter((id) =>
						availableFavoriteIds.has(id),
					),
				),
			);
		}
	}, [uniqueModelOptions]);
	const selectedModelIds = useMemo(() => {
		const ids: string[] = [];
		if (activeThread?.modelId) {
			ids.push(activeThread.modelId);
		}
		for (const id of compareModelIds ?? []) {
			if (!id || id === activeThread?.modelId) continue;
			ids.push(id);
		}
		return Array.from(new Set(ids));
	}, [activeThread?.modelId, compareModelIds]);
	const showResponseLayoutControl = selectedModelIds.length > 1;
	const compareModelIdSet = useMemo(
		() =>
			new Set(
				selectedModelIds.filter((id) => id !== activeThread?.modelId),
			),
		[selectedModelIds, activeThread?.modelId],
	);
	const selectedModelLabelById = useMemo(() => {
		const labelById = new Map<string, string>();
		for (const option of modelOptions.active) {
			labelById.set(option.modelId, option.label);
		}
		for (const option of modelOptions.comingSoon) {
			labelById.set(option.modelId, option.label);
		}
		return labelById;
	}, [modelOptions.active, modelOptions.comingSoon]);
	const selectedModelOrgIdById = useMemo(() => {
		const orgIdById = new Map<string, string>();
		for (const option of modelOptions.active) {
			orgIdById.set(option.modelId, option.orgId);
		}
		for (const option of modelOptions.comingSoon) {
			orgIdById.set(option.modelId, option.orgId);
		}
		return orgIdById;
	}, [modelOptions.active, modelOptions.comingSoon]);
	const getModelCapabilities = (modelId: string): UnifiedChatEndpoint[] =>
		modelCapabilitiesById?.[modelId] ?? ["responses"];
	const supportsModelAudioInput = (modelId: string) =>
		modelSupportsAudioInputById?.[modelId] === true;
	const isModelCapabilityCompatible = (modelId: string) =>
		(!requiredCapability ||
			getModelCapabilities(modelId).includes(requiredCapability)) &&
		(!requireAudioInput || supportsModelAudioInput(modelId));
	const selectableBrowseModelOptions = useMemo(() => {
		const seenModelIds = new Set<string>();
		return [
			...favoriteActiveOptions,
			...groupedActiveOptions.flatMap((group) => group.items),
		].filter((option) => {
			const capabilityEndpoints =
				modelCapabilitiesById?.[option.modelId] ?? ["responses"];
			const capabilityCompatible =
				(!requiredCapability ||
					capabilityEndpoints.includes(requiredCapability)) &&
				(!requireAudioInput ||
					modelSupportsAudioInputById?.[option.modelId] === true);
			if (
				seenModelIds.has(option.modelId) ||
				isChatModelRowDisabled(option, { capabilityCompatible })
			) {
				return false;
			}
			seenModelIds.add(option.modelId);
			return true;
		});
	}, [
		favoriteActiveOptions,
		groupedActiveOptions,
		modelCapabilitiesById,
		modelSupportsAudioInputById,
		requireAudioInput,
		requiredCapability,
	]);
	const resolvedActiveBrowseModelId = useMemo(() => {
		if (
			activeBrowseModelId &&
			selectableBrowseModelOptions.some(
				(option) => option.modelId === activeBrowseModelId,
			)
		) {
			return activeBrowseModelId;
		}
		return selectableBrowseModelOptions[0]?.modelId ?? null;
	}, [activeBrowseModelId, selectableBrowseModelOptions]);
	const getIncompatibleCapabilityLabel = (modelId: string) => {
		if (requireAudioInput && !supportsModelAudioInput(modelId)) {
			return tChat("capabilities.audioInput");
		}
		const labels = Array.from(
			new Set(
				getModelCapabilities(modelId).map((capability) =>
					tChat(`capabilities.${CAPABILITY_MESSAGE_KEYS[capability]}`),
				),
			),
		);
		if (labels.length === 0) return tChat("capabilities.text");
		if (labels.length === 1) return labels[0];
		return labels.slice(0, 2).join("/");
	};
	const closeModelPicker = () => {
		modelPickerModifierClickRef.current = null;
		setModelSearchValue("");
		setActiveBrowseModelId(null);
		onModelPickerOpenChange(false);
	};
	const commitModelPickerSelection = (
		commit: () => void,
		keepPickerOpen = false,
	) => {
		if (!keepPickerOpen) closeModelPicker();
		commit();
	};
	const handleModelSelect = (modelId: string, keepPickerOpen = false) => {
		const option = modelOptionById.get(modelId);
		if (
			!option ||
			isChatModelRowDisabled(option, {
				capabilityCompatible: isModelCapabilityCompatible(modelId),
				withComingSoonBadge: option.gatewayStatus === "inactive",
			})
		) {
			return;
		}
		const canKeepPickerOpen =
			keepPickerOpen &&
			allowModelCompare &&
			(!activeThread?.modelId || Boolean(onCompareModelIdsChange));
		if (!allowModelCompare) {
			commitModelPickerSelection(() => onUpdateModel(modelId));
			return;
		}
		if (!activeThread?.modelId) {
			commitModelPickerSelection(
				() => onUpdateModel(modelId),
				canKeepPickerOpen,
			);
			return;
		}
		if (activeThread.modelId === modelId) {
			if (selectedModelIds.length > 0) {
				commitModelPickerSelection(
					() => onRemoveModel?.(modelId),
					canKeepPickerOpen,
				);
				return;
			}
			closeModelPicker();
			return;
		}
		if (!onCompareModelIdsChange) {
			commitModelPickerSelection(() => onUpdateModel(modelId));
			return;
		}
		const nextSet = new Set(compareModelIdSet);
		if (nextSet.has(modelId)) {
			nextSet.delete(modelId);
		} else {
			nextSet.add(modelId);
		}
		const nextModelIds = Array.from(nextSet);
		commitModelPickerSelection(
			() => onCompareModelIdsChange(nextModelIds),
			canKeepPickerOpen,
		);
	};
	const handleModelPickerDialogOpenChange = (open: boolean) => {
		if (!open) {
			closeModelPicker();
			return;
		}
		onModelPickerOpenChange(true);
	};
	const focusModelSearchInput = useCallback(() => {
		const input =
			modelSearchInputRef.current ??
			document.querySelector<HTMLInputElement>(
				"[data-chat-model-selector-search='true']",
			);
		input?.focus({ preventScroll: true });
	}, []);
	const scheduleModelSearchFocus = useCallback(() => {
		const frame = requestAnimationFrame(focusModelSearchInput);
		return () => {
			cancelAnimationFrame(frame);
		};
	}, [focusModelSearchInput]);
	useEffect(() => {
		if (!modelPickerOpen) return;
		return scheduleModelSearchFocus();
	}, [modelPickerOpen, scheduleModelSearchFocus]);
	useEffect(() => {
		if (!modelPickerOpen) return;
		const handleModelPickerKeyDown = (event: globalThis.KeyboardEvent) => {
			if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) {
				return;
			}
			const target = event.target;
			if (
				target instanceof HTMLElement &&
				target.closest("[data-chat-model-selector-search='true']")
			) {
				return;
			}
			const input =
				modelSearchInputRef.current ??
				document.querySelector<HTMLInputElement>(
					"[data-chat-model-selector-search='true']",
				);
			if (!input) return;
			if (event.key.length === 1) {
				event.preventDefault();
				event.stopPropagation();
				input.focus({ preventScroll: true });
				setModelSearchValue((value) => `${value}${event.key}`);
				return;
			}
			if (event.key === "Backspace") {
				event.preventDefault();
				event.stopPropagation();
				input.focus({ preventScroll: true });
				setModelSearchValue((value) => value.slice(0, -1));
			}
		};
		window.addEventListener("keydown", handleModelPickerKeyDown, true);
		return () => {
			window.removeEventListener("keydown", handleModelPickerKeyDown, true);
		};
	}, [modelPickerOpen]);
	const handleRemoveModel = (modelId: string) => {
		onRemoveModel?.(modelId);
	};
	const handleOpenModelSettings = (modelId: string) => {
		if (onOpenModelSettingsForModel) {
			onOpenModelSettingsForModel(modelId);
			return;
		}
		onOpenModelSettings();
	};
	const moveSelectedModelToIndex = (modelId: string, targetIndex: number) => {
		if (!onSelectedModelOrderChange || selectedModelIds.length < 2) return;
		const sourceIndex = selectedModelIds.indexOf(modelId);
		if (sourceIndex === -1) return;
		const nextIds = [...selectedModelIds];
		const [movedModelId] = nextIds.splice(sourceIndex, 1);
		if (!movedModelId) return;
		const clampedTargetIndex = Math.max(
			0,
			Math.min(targetIndex, nextIds.length),
		);
		nextIds.splice(clampedTargetIndex, 0, movedModelId);
		onSelectedModelOrderChange(Array.from(new Set(nextIds)));
	};
	const renderSelectedModelChip = (modelId: string) => {
		const orgId = selectedModelOrgIdById.get(modelId) ?? getOrgId(modelId);
		const baseLabel = (selectedModelLabelById.get(modelId) ?? modelId).split(
			":",
		)[0];
		const label = modelDisplayNameById?.[modelId]?.trim() || baseLabel;
		const simulated = (activeThread?.settings.modelOverridesById?.[modelId]?.providerId ??
			activeThread?.settings.providerId) === FAKE_PROVIDER_ID;
		const modelEnabled = modelEnabledById?.[modelId] !== false;
		const canRemoveModel = Boolean(onRemoveModel);
		const canToggleModelEnabled = Boolean(onUpdateModelSettingsForModel);
		const canReorderModels =
			Boolean(onSelectedModelOrderChange) && selectedModelIds.length > 1;
		const selectedModelIndex = selectedModelIds.indexOf(modelId);
		const canMoveLeft = canReorderModels && selectedModelIndex > 0;
		const canMoveRight =
			canReorderModels &&
			selectedModelIndex >= 0 &&
			selectedModelIndex < selectedModelIds.length - 1;
		return (
			<ContextMenu key={modelId}>
				<ContextMenuTrigger asChild>
					<div
						className="relative shrink-0 rounded-md"
					>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => handleOpenModelSettings(modelId)}
							aria-label={tModelPicker("modelActionsHint", { model: label })}
							className={cn(
								"h-7 max-w-[220px] gap-1.5 rounded-md pl-2",
								!modelEnabled && "opacity-55",
								canRemoveModel ? "pr-7" : "pr-2",
							)}
						>
							<Logo
								id={orgId}
								alt={label}
								width={14}
								height={14}
								className="shrink-0 rounded-none"
							/>
							<span className="truncate text-xs">{label}</span>
							{simulated && <span className="shrink-0 rounded bg-muted px-1 text-[11px] text-muted-foreground">Fake Provider</span>}
						</Button>
						{canRemoveModel ? (
							<button
								type="button"
								className="absolute right-1 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
								onClick={(event) => {
									event.preventDefault();
									event.stopPropagation();
									handleRemoveModel(modelId);
								}}
								aria-label={tModelPicker("removeModel", { model: label })}
							>
								<X className="h-3.5 w-3.5" />
							</button>
						) : null}
					</div>
				</ContextMenuTrigger>
				<ContextMenuContent className="min-w-48">
					<div className="max-w-44 truncate px-2 py-1 text-xs text-muted-foreground">
						{label}
					</div>
					<ContextMenuItem
						onClick={(event) => {
							event.preventDefault();
							handleOpenModelSettings(modelId);
						}}
					>
						<Settings2 className="h-4 w-4" />
						{tUi("actions.modelSettings")}
					</ContextMenuItem>
					{canToggleModelEnabled ? (
						<ContextMenuItem
							onClick={(event) => {
								event.preventDefault();
								onUpdateModelSettingsForModel?.(modelId, {
									enabled: !modelEnabled,
								});
							}}
						>
							{modelEnabled ? (
								<PowerOff className="h-4 w-4" />
							) : (
								<Power className="h-4 w-4" />
							)}
							{modelEnabled
								? tUi("chatSettings.disableModel")
								: tUi("chatSettings.enableModel")}
						</ContextMenuItem>
					) : null}
					{canReorderModels ? (
						<>
							<ContextMenuSeparator />
							<ContextMenuItem
								disabled={!canMoveLeft}
								onClick={(event) => {
									event.preventDefault();
									moveSelectedModelToIndex(modelId, 0);
								}}
							>
								<ChevronsLeft className="h-4 w-4" />
								{tUi("chat.moveToFront")}
							</ContextMenuItem>
							<ContextMenuItem
								disabled={!canMoveLeft}
								onClick={(event) => {
									event.preventDefault();
									moveSelectedModelToIndex(
										modelId,
										selectedModelIndex - 1,
									);
								}}
							>
								<ArrowLeft className="h-4 w-4" />
								{tUi("chat.moveLeft")}
							</ContextMenuItem>
							<ContextMenuItem
								disabled={!canMoveRight}
								onClick={(event) => {
									event.preventDefault();
									moveSelectedModelToIndex(
										modelId,
										selectedModelIndex + 1,
									);
								}}
							>
								<ArrowRight className="h-4 w-4" />
								{tUi("chat.moveRight")}
							</ContextMenuItem>
						</>
					) : null}
					{canRemoveModel ? (
						<ContextMenuSeparator />
					) : null}
					{canRemoveModel ? (
						<ContextMenuItem
							onClick={(event) => {
								event.preventDefault();
								handleRemoveModel(modelId);
							}}
						>
							<X className="h-4 w-4" />
							{tUi("actions.remove")}
						</ContextMenuItem>
					) : null}
					{canRemoveModel ? (
						<ContextMenuItem
							onClick={(event) => {
								event.preventDefault();
								onRemoveAllModels?.();
							}}
							variant="destructive"
						>
							<Trash2 className="h-4 w-4" />
							{tUi("actions.removeAll")}
						</ContextMenuItem>
					) : null}
				</ContextMenuContent>
			</ContextMenu>
		);
	};
	const normalizeSearch = (value: string) =>
		value
			.toLowerCase()
			.replace(/[\s._-]+/g, " ")
			.replace(/[^a-z0-9 ]/g, "")
			.trim();
	const buildSearchKeywords = (option: ModelOption) => {
		const modelId = option.modelId;
		const dotted = modelId.replace(/-/g, ".");
		const dashed = modelId.replace(/\./g, "-");
		const compact = modelId.replace(/[\s._-]+/g, "");
		return Array.from(
			new Set(
				[
					option.modelId,
					option.label,
					option.orgId,
					dotted,
					dashed,
					compact,
					normalizeSearch(modelId),
					normalizeSearch(option.label),
				].filter(Boolean)
			)
		);
	};
	const computeModelSearchScore = (option: ModelOption, query: string) => {
		const normalizedQuery = normalizeSearch(query);
		if (!normalizedQuery) return 0;

		const modelId = normalizeSearch(option.modelId);
		const label = normalizeSearch(option.label);
		const orgName = normalizeSearch(option.orgName);
		const orgId = normalizeSearch(option.orgId);
		const providerIds = option.providerIds.map((providerId) =>
			normalizeSearch(providerId),
		);
		const providerNames = option.providerNames.map((providerName) =>
			normalizeSearch(providerName),
		);
		const terms = normalizedQuery.split(/\s+/).filter(Boolean);
		const haystack = [modelId, label, orgName, orgId, ...providerIds, ...providerNames]
			.join(" ")
			.trim();
		if (terms.length > 1 && !terms.every((term) => haystack.includes(term))) {
			return 0;
		}
		if (terms.length === 1 && !haystack.includes(terms[0])) {
			return 0;
		}

		let score = 0;
		if (modelId === normalizedQuery) score += 2200;
		if (label === normalizedQuery) score += 2000;
		if (modelId.startsWith(normalizedQuery)) score += 1400;
		if (label.startsWith(normalizedQuery)) score += 1300;
		if (orgName.startsWith(normalizedQuery) || orgId.startsWith(normalizedQuery)) {
			score += 920;
		}
		if (
			providerNames.some((providerName) =>
				providerName.startsWith(normalizedQuery),
			)
		) {
			score += 900;
		}
		if (
			providerIds.some((providerId) => providerId.startsWith(normalizedQuery))
		) {
			score += 880;
		}
		if (modelId.includes(normalizedQuery)) score += 760;
		if (label.includes(normalizedQuery)) score += 700;
		if (orgName.includes(normalizedQuery) || orgId.includes(normalizedQuery)) {
			score += 520;
		}
		if (
			providerNames.some((providerName) =>
				providerName.includes(normalizedQuery),
			) ||
			providerIds.some((providerId) => providerId.includes(normalizedQuery))
		) {
			score += 460;
		}

		for (const term of terms) {
			if (modelId.startsWith(term)) score += 220;
			if (label.startsWith(term)) score += 190;
			if (modelId.includes(term)) score += 130;
			if (label.includes(term)) score += 120;
			if (orgName.includes(term) || orgId.includes(term)) score += 100;
			if (
				providerNames.some((providerName) => providerName.includes(term)) ||
				providerIds.some((providerId) => providerId.includes(term))
			) {
				score += 90;
			}
		}

		if (option.gatewayStatus === "active") score += 10;
		return score;
	};
	const normalizedModelSearchValue = useMemo(
		() => normalizeSearch(modelSearchValue),
		[modelSearchValue],
	);
	const hasModelSearchValue = normalizedModelSearchValue.length > 0;
	// What the header workspace's rules hide from this list (read-only; rules are edited on the settings pages), so a
	// missing model is explained rather than just absent: a count, or the hidden models a search matches.
	const modelAccess = useChatModelAccess();
	const hiddenSearchMatches = useMemo(
		() => (hasModelSearchValue ? hiddenModelsMatching(modelAccess, modelSearchValue) : []),
		[hasModelSearchValue, modelAccess, modelSearchValue],
	);
	const modelAccessNotice = !modelAccess?.restricted
		? null
		: hasModelSearchValue
			? hiddenSearchMatches.length === 1
				? tModelPicker("hiddenModelMatch", { model: hiddenSearchMatches[0]!.name })
				: hiddenSearchMatches.length > 1
					? tModelPicker("hiddenModelMatches", { count: hiddenSearchMatches.length })
					: null
			: modelAccess.hiddenModelCount > 0
				? tModelPicker(modelAccess.limitedModelCount > 0 ? "hiddenAndLimitedByRules" : "hiddenByRules", { count: modelAccess.hiddenModelCount, workspace: modelAccess.workspaceName })
				: modelAccess.limitedModelCount > 0
					? tModelPicker("limitedByRules", { count: modelAccess.limitedModelCount, workspace: modelAccess.workspaceName })
					: null;
	const searchRanking = useMemo(() => {
		if (!hasModelSearchValue) {
			return { total: 0, results: [] as Array<{ option: ModelOption; score: number }> };
		}
		const scored = uniqueModelOptions
			.filter(optionMatchesQuickFilters)
			.map((option) => ({
				option,
				score: computeModelSearchScore(option, normalizedModelSearchValue),
			}))
			.filter((entry) => entry.score > 0)
			.sort((a, b) => {
				if (b.score !== a.score) return b.score - a.score;
				if (a.option.gatewayStatus !== b.option.gatewayStatus) {
					return a.option.gatewayStatus === "active" ? -1 : 1;
				}
				return compareByReleaseDateDesc(a.option, b.option);
			});
		return { total: scored.length, results: scored.slice(0, 25) };
	}, [
		hasModelSearchValue,
		normalizedModelSearchValue,
		optionMatchesQuickFilters,
		uniqueModelOptions,
	]);
	const searchResultTotalCount = searchRanking.total;
	const rankedSearchResults = searchRanking.results;
	const toggleFavoriteModel = (modelId: string) => {
		setFavoriteModelIdSet((prev) => {
			const normalizedId = normalizeFavoriteModelId(modelId);
			const next = new Set(prev);
			if (next.has(normalizedId)) {
				next.delete(normalizedId);
			} else {
				next.add(normalizedId);
			}
			if (typeof window !== "undefined") {
				chatLocalStorage.setItem(
					MODEL_SELECTOR_FAVORITES_STORAGE_KEY,
					JSON.stringify(Array.from(next)),
				);
			}
			return next;
		});
	};
	const isModelSelected = (modelId: string) =>
		activeThread?.modelId === modelId || compareModelIdSet.has(modelId);
	const isModelDisabledForPicker = (
		option: ModelOption,
		withComingSoonBadge = false,
	) =>
		isChatModelRowDisabled(option, {
			capabilityCompatible: isModelCapabilityCompatible(option.modelId),
			withComingSoonBadge,
		});
	const renderModelOptionContent = (
		option: ModelOption,
		withComingSoonBadge = false,
	) => (
		<div className="flex min-w-0 flex-1 items-center gap-1.5">
			<div className="flex min-w-0 flex-1 items-center gap-1.5">
				<span className="truncate text-sm font-medium">
					{option.orgName}: {option.label.split(":")[0]}
				</span>
				{option.modelId.includes(":") ? (
					<Badge {...getModelBadgeProps(option.modelId.split(":")[1])}>
						{option.modelId.split(":")[1].replace(/^free$/, tUi("chatSettings.free"))}
					</Badge>
				) : null}
				{isModelSelected(option.modelId) ? (
					<CircleCheck className="h-4 w-4 shrink-0 text-foreground/70" />
				) : null}
				{option.chatBlockedReasons.length ? (
					<Badge variant="destructive" className="h-4 rounded-sm px-1.5 text-[10px] font-medium">
						{tUi("chatSettings.blocked")}
					</Badge>
				) : withComingSoonBadge ? (
					<Badge
						variant="outline"
						className="h-4 rounded-[4px] border-dashed px-1.5 text-[10px] font-medium"
					>
						{tUi("chatSettings.comingSoon")}
					</Badge>
				) : null}
				{!isModelCapabilityCompatible(option.modelId) ? (
					<Badge variant="outline" className="text-[10px] px-1.5 py-0">
						{tUi("chatSettings.onlyCapability", { capability: getIncompatibleCapabilityLabel(option.modelId) })}
					</Badge>
				) : null}
			</div>
			<div className="flex shrink-0 items-center">
				<button
					type="button"
					className={cn(
						"inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors",
						favoriteModelIdSet.has(normalizeFavoriteModelId(option.modelId))
							? "text-amber-500 hover:bg-amber-500/10"
							: "text-muted-foreground hover:bg-muted hover:text-foreground",
					)}
					onMouseDown={(event) => {
						event.preventDefault();
						event.stopPropagation();
					}}
					onClick={(event) => {
						event.preventDefault();
						event.stopPropagation();
						toggleFavoriteModel(option.modelId);
					}}
					aria-label={
						favoriteModelIdSet.has(normalizeFavoriteModelId(option.modelId))
							? tUi("chatSettings.removeFavorite", { model: option.label })
							: tUi("chatSettings.addFavorite", { model: option.label })
					}
					title={
						favoriteModelIdSet.has(normalizeFavoriteModelId(option.modelId))
							? tUi("chatSettings.removeFavorite", { model: option.label })
							: tUi("chatSettings.addFavorite", { model: option.label })
					}
				>
					<Star
						className="h-4 w-4"
						fill={
							favoriteModelIdSet.has(normalizeFavoriteModelId(option.modelId))
								? "currentColor"
								: "none"
						}
					/>
				</button>
			</div>
		</div>
	);
	const renderModelOptionItem = (
		option: ModelOption,
		options?: { withComingSoonBadge?: boolean },
	) => {
		const withComingSoonBadge = options?.withComingSoonBadge ?? false;
		const isDisabled = isModelDisabledForPicker(option, withComingSoonBadge);
		return (
			<ModelSelectorItem
				key={option.modelId}
				value={option.modelId}
				onMouseDown={(event) => {
					modelPickerModifierClickRef.current = {
						modelId: option.modelId,
						keepPickerOpen: event.ctrlKey || event.metaKey,
					};
				}}
				onSelect={() => {
					const keepPickerOpen =
						modelPickerModifierClickRef.current?.modelId === option.modelId &&
						modelPickerModifierClickRef.current.keepPickerOpen;
					modelPickerModifierClickRef.current = null;
					handleModelSelect(option.modelId, keepPickerOpen);
				}}
				keywords={buildSearchKeywords(option)}
				className={cn(
					"flex min-h-8 items-center gap-2 py-1",
					isDisabled && "opacity-60",
					isModelSelected(option.modelId) && "bg-foreground/5",
				)}
				disabled={isDisabled}
			>
				<Logo
					id={option.orgId}
					alt={option.orgId}
					width={16}
					height={16}
					className={cn(
						"shrink-0 rounded-none",
						option.gatewayStatus === "inactive" && "grayscale",
					)}
				/>
				{renderModelOptionContent(option, withComingSoonBadge)}
			</ModelSelectorItem>
		);
	};
	const renderVirtualizedModelOption = (option: ModelOption) => (
		<>
			<Logo
				id={option.orgId}
				alt={option.orgId}
				width={16}
				height={16}
				className={cn(
					"shrink-0 rounded-none",
					option.gatewayStatus === "inactive" && "grayscale",
				)}
			/>
			{renderModelOptionContent(
				option,
				option.gatewayStatus === "inactive",
			)}
		</>
	);
	const setModelCatalogInput = useVirtualizedModelCatalogInput({
		enabled: modelPickerOpen && !hasModelSearchValue,
		activeItemKey: resolvedActiveBrowseModelId,
		listboxId: modelCatalogListboxId,
	});
	const setModelSearchInput = useCallback(
		(input: HTMLInputElement | null) => {
			modelSearchInputRef.current = input;
			setModelCatalogInput(input);
		},
		[setModelCatalogInput],
	);
	const handleModelSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		// Enter and the arrow keys confirm and move between IME candidates (Japanese, Chinese); leave them to the IME.
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		if (keepSearchTextKeys(event)) return;
		if (hasModelSearchValue || selectableBrowseModelOptions.length === 0) {
			return;
		}
		if (event.key === "Enter") {
			if (resolvedActiveBrowseModelId) {
				event.preventDefault();
				event.stopPropagation();
				handleModelSelect(resolvedActiveBrowseModelId);
			}
			return;
		}
		const nextModelId = getNextVirtualizedModelCatalogItemKey(
			selectableBrowseModelOptions.map((option) => option.modelId),
			resolvedActiveBrowseModelId,
			event.key,
		);
		if (!nextModelId) return;
		event.preventDefault();
		event.stopPropagation();
		setActiveBrowseModelId(nextModelId);
	};

	return (
		<header className="flex min-w-0 items-center justify-between gap-2 border-b border-border px-3 py-3 md:px-5">
			<div className="flex min-w-0 flex-1 items-center gap-1">
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size="icon"
							className="group -ml-1"
							onClick={toggleSidebar}
							aria-label={sidebarState === "expanded" ? tRooms("collapseSidebar") : tRooms("openSidebar")}
						>
							{sidebarState === "expanded" ? (
								<PanelLeftClose className="h-5 w-5" />
							) : (
								<PanelLeftOpen className="h-5 w-5" />
							)}
						</Button>
					</TooltipTrigger>
					<TooltipContent
						side={sidebarState === "collapsed" ? "right" : "bottom"}
						align="center"
						sideOffset={8}
					>
						{sidebarState === "expanded" ? tRooms("collapseSidebar") : tRooms("openSidebar")}
					</TooltipContent>
				</Tooltip>
				{selectedModelIds.length > 0 ? (
					<ScrollArea
						scrollBarOrientation="horizontal"
						className="h-8 min-w-0 max-w-[min(58vw,520px)] overflow-visible lg:max-w-[760px] xl:max-w-[880px] [&_[data-orientation=horizontal][data-slot=scroll-area-scrollbar]]:translate-y-2"
						viewportClassName="h-8 overscroll-x-contain"
					>
						<div className="flex h-8 w-max items-center gap-1 pr-2">
							{selectedModelIds.map(renderSelectedModelChip)}
						</div>
					</ScrollArea>
				) : null}
				<ModelSelector
					open={modelPickerOpen}
					onOpenChange={handleModelPickerDialogOpenChange}
				>
					<ModelSelectorTrigger asChild>
						<Button
							variant={selectedModelIds.length === 0 ? "outline" : "ghost"}
							size="sm"
							aria-label={selectedModelIds.length === 0 ? tChat("selectModel") : tUi("accessibility.addModel")}
							title={tUi("accessibility.addModelShortcut", { shortcut: "Ctrl/Cmd+Shift+M" })}
							className={cn(
								"h-8 gap-1.5 rounded-md",
								selectedModelIds.length === 0 ? "px-2.5 text-xs" : "w-8 px-0",
							)}
						>
							<Plus className="h-4 w-4" />
							{selectedModelIds.length === 0 ? (
								<span className="truncate text-xs">{tChat("selectModel")}</span>
							) : null}
						</Button>
					</ModelSelectorTrigger>
					<ModelSelectorContent
						title={tChat("selectModel")}
						className="w-[min(92vw,560px)] max-w-none sm:max-w-none"
						commandProps={{ shouldFilter: false }}
						initialFocus={modelSearchInputRef}
					>
					<ModelSelectorInput
							ref={setModelSearchInput}
							data-chat-model-selector-search="true"
							placeholder={tUi("accessibility.searchModels")}
							value={modelSearchValue}
							onValueChange={setModelSearchValue}
							onKeyDown={handleModelSearchKeyDown}
					/>
					{modelAccessNotice ? (
						<p role="note" className="flex items-start gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
							<ShieldCheck aria-hidden className="mt-px size-3.5 shrink-0" />
							<span>
								{modelAccessNotice}{" "}
								<Link href={MODEL_ACCESS_RULES_HREF} className="font-medium text-foreground underline-offset-4 hover:underline">{tModelPicker("viewRules")}</Link>
							</span>
						</p>
					) : null}
					{Array.from(new Map([...modelOptions.active, ...modelOptions.comingSoon].flatMap((option) => option.chatBlockedReasons).map((reason) => [reason.settingsHref, reason])).values()).length ? (
						<div className="flex flex-wrap gap-x-3 gap-y-1 border-b px-4 py-2 text-xs text-muted-foreground">
			<span>{tUi("chatSettings.policyUnavailable")}</span>
							{Array.from(new Map([...modelOptions.active, ...modelOptions.comingSoon].flatMap((option) => option.chatBlockedReasons).map((reason) => [reason.settingsHref, reason])).values()).map((reason) => (
								<Link key={reason.settingsHref} href={reason.settingsHref} className="font-medium text-foreground underline underline-offset-4">{localizedWorkspacePolicyReason(tPolicy, reason)}</Link>
							))}
						</div>
					) : null}
						<div className="flex items-center gap-1 border-b border-border px-3 py-2">
							<Button
								type="button"
								variant="outline"
								size="sm"
								aria-pressed={quickFilters.free}
								onClick={() => toggleQuickFilter("free")}
								className={cn(
									"h-7 rounded-md px-2.5 text-xs font-medium transition-colors",
									quickFilters.free
										? "border-sky-600 bg-sky-600 text-white hover:border-sky-700 hover:bg-sky-700 hover:text-white dark:border-sky-300 dark:bg-sky-300 dark:text-slate-950 dark:hover:border-sky-200 dark:hover:bg-sky-200 dark:hover:text-slate-950"
										: "border-border bg-transparent text-slate-900 hover:bg-slate-100 hover:text-slate-950 dark:border-white/25 dark:bg-transparent dark:text-slate-100 dark:hover:bg-white/10 dark:hover:text-white",
								)}
							>
				{tUi("chatSettings.free")}
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								aria-pressed={quickFilters.new}
								onClick={() => toggleQuickFilter("new")}
								className={cn(
									"h-7 rounded-md px-2.5 text-xs font-medium transition-colors",
									quickFilters.new
										? "border-sky-600 bg-sky-600 text-white hover:border-sky-700 hover:bg-sky-700 hover:text-white dark:border-sky-300 dark:bg-sky-300 dark:text-slate-950 dark:hover:border-sky-200 dark:hover:bg-sky-200 dark:hover:text-slate-950"
										: "border-border bg-transparent text-slate-900 hover:bg-slate-100 hover:text-slate-950 dark:border-white/25 dark:bg-transparent dark:text-slate-100 dark:hover:bg-white/10 dark:hover:text-white",
								)}
							>
				{tUi("chatSettings.new")}
							</Button>
							<Button
								type="button"
								variant="outline"
								size="sm"
								aria-pressed={quickFilters.hideUnavailable}
								onClick={() => toggleQuickFilter("hideUnavailable")}
								className={cn(
									"h-7 rounded-md px-2.5 text-xs font-medium transition-colors",
									quickFilters.hideUnavailable
										? "border-sky-600 bg-sky-600 text-white hover:border-sky-700 hover:bg-sky-700 hover:text-white dark:border-sky-300 dark:bg-sky-300 dark:text-slate-950 dark:hover:border-sky-200 dark:hover:bg-sky-200 dark:hover:text-slate-950"
										: "border-border bg-transparent text-slate-900 hover:bg-slate-100 hover:text-slate-950 dark:border-white/25 dark:bg-transparent dark:text-slate-100 dark:hover:bg-white/10 dark:hover:text-white",
								)}
								title={tCopy("hideUnavailableHelp")}
							>
								{tCopy("hideUnavailable")}
							</Button>
							{allowModelCompare ? (
								<span className="ml-auto hidden text-[11px] text-muted-foreground sm:inline">
									{tCopy("addMultipleShortcut")}
								</span>
							) : null}
						</div>
						{hasModelSearchValue ? (
							<ModelSelectorList
								className="max-h-[70vh]"
								viewportClassName="p-3"
							>
								<ModelSelectorEmpty>
								{tRooms("noModelsFound")}
								</ModelSelectorEmpty>
								<ModelSelectorGroup
									heading={searchResultTotalCount > 25
										? tModelPicker("resultsWithTotal", { count: 25, total: searchResultTotalCount })
										: tModelPicker("results", { count: searchResultTotalCount })}
									className="pb-2 [&_[cmdk-group-heading]]:text-foreground [&_[cmdk-group-heading]]:font-semibold"
								>
									{rankedSearchResults.map(({ option }) =>
										renderModelOptionItem(option, {
											withComingSoonBadge: option.gatewayStatus === "inactive",
										}),
									)}
								</ModelSelectorGroup>
							</ModelSelectorList>
						) : (
							<VirtualizedModelCatalog
								sections={virtualizedModelSections}
								getItemKey={getModelOptionKey}
								activeItemKey={resolvedActiveBrowseModelId}
								isItemDisabled={(option) =>
									isModelDisabledForPicker(
										option,
										option.gatewayStatus === "inactive",
									)
								}
								onActiveItemChange={setActiveBrowseModelId}
								listboxId={modelCatalogListboxId}
								onSelectItem={(option, event) =>
									handleModelSelect(
										option.modelId,
										event.ctrlKey || event.metaKey,
									)
								}
								renderItem={renderVirtualizedModelOption}
							/>
						)}
					</ModelSelectorContent>
				</ModelSelector>
			</div>
			<div className="flex shrink-0 items-center gap-2">
				{showResponseLayoutControl ? (
					<DropdownMenu>
						<Tooltip>
							<TooltipTrigger asChild>
								<DropdownMenuTrigger render={<Button
										variant="outline"
										size="sm"
										className="h-8 gap-1.5 rounded-md bg-muted/40 px-2.5 text-xs font-medium shadow-none"
										aria-label={tUi("responseLayout.label")} />}>

										{responseLayout === "side-by-side" ? (
											<Columns2 className="h-4 w-4" />
										) : (
											<List className="h-4 w-4" />
										)}
										<span className="hidden xl:inline">
											{responseLayout === "side-by-side"
												? tUi("responseLayout.sideBySide")
												: tUi("responseLayout.sequential")}
										</span>
										<ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />

								</DropdownMenuTrigger>
							</TooltipTrigger>
							<TooltipContent className="max-w-64 text-left">
								<div className="grid gap-1">
									<p className="text-xs font-medium">
										{responseLayout === "side-by-side"
											? tUi("responseLayout.sideBySideTitle")
											: tUi("responseLayout.sequentialTitle")}
									</p>
									<p className="text-xs text-muted-foreground">
										{responseLayout === "side-by-side"
											? tUi("responseLayout.sideBySideDescription")
											: tUi("responseLayout.sequentialDescription")}
									</p>
								</div>
							</TooltipContent>
						</Tooltip>
						<DropdownMenuContent align="end" sideOffset={8} className="w-72 rounded-md [&_[data-slot=dropdown-menu-item]]:rounded-md">
							<DropdownMenuItem
								onClick={() => onResponseLayoutChange("sequential")}
								className="items-start gap-2"
							>
								<List className="mt-0.5 h-4 w-4 text-muted-foreground" />
								<span className="grid min-w-0 flex-1 gap-0.5">
									<span>{tUi("responseLayout.sequential")}</span>
									<span className="whitespace-normal text-xs leading-4 text-muted-foreground">
										{tUi("responseLayout.sequentialOptionDescription")}
									</span>
								</span>
								{responseLayout === "sequential" ? (
									<Check className="mt-0.5 h-4 w-4" />
								) : null}
							</DropdownMenuItem>
							<DropdownMenuItem
								onClick={() => onResponseLayoutChange("side-by-side")}
								className="items-start gap-2"
							>
								<Columns2 className="mt-0.5 h-4 w-4 text-muted-foreground" />
								<span className="grid min-w-0 flex-1 gap-0.5">
									<span>{tUi("responseLayout.sideBySide")}</span>
									<span className="whitespace-normal text-xs leading-4 text-muted-foreground">
										{tUi("responseLayout.sideBySideOptionDescription")}
									</span>
								</span>
								{responseLayout === "side-by-side" ? (
									<Check className="mt-0.5 h-4 w-4" />
								) : null}
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				) : null}
				<RoomSdkExport request={sdkRequest} />
				{onInteractiveAnswersChange && (
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant={activeThread?.settings.interactiveAnswers ? "secondary" : "ghost"}
								size="icon"
								disabled={!activeThread || interactiveAnswersDisabled}
								onClick={() => onInteractiveAnswersChange(!activeThread?.settings.interactiveAnswers)}
								aria-label={tUi("openui.title")}
								aria-pressed={activeThread?.settings.interactiveAnswers ?? false}
							>
								<PanelsTopLeft className="h-4 w-4" />
							</Button>
						</TooltipTrigger>
						<TooltipContent>{tUi("openui.experimentLabel")}</TooltipContent>
					</Tooltip>
				)}
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant={temporaryMode ? "secondary" : "ghost"}
							size="icon"
							onClick={onToggleTemporaryMode}
							aria-label={
								temporaryMode
									? tUi("temporaryChat.turnOff")
									: tUi("temporaryChat.turnOn")
							}
						>
							<MessageCircleDashed className="h-4 w-4" />
						</Button>
					</TooltipTrigger>
					<TooltipContent>
						{tUi("temporaryChat.tooltip")}
					</TooltipContent>
				</Tooltip>
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size="icon"
							onClick={() => onSettingsOpenChange(true)}
							aria-label={tUi("chatSettings.open")}
						>
							<Settings className="h-5 w-5" />
						</Button>
					</TooltipTrigger>
					<TooltipContent>{tUi("chatSettings.title")}</TooltipContent>
				</Tooltip>
				<Dialog open={settingsOpen} onOpenChange={onSettingsOpenChange}>
					<DialogContent
						showCloseButton={false}
						className="max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] overflow-hidden p-0 md:max-h-[520px] md:w-[760px] md:max-w-[760px] lg:w-[820px] lg:max-w-[820px]"
					>
						<DialogTitle className="sr-only">{tUi("chatSettings.title")}</DialogTitle>
						<DialogDescription className="sr-only">
							{tUi("chatSettings.description")}
						</DialogDescription>
						<div className="flex h-[calc(100dvh-1rem)] max-h-[520px] flex-1 flex-col overflow-hidden">
							<div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-3 sm:px-4">
								<div className="min-w-0 flex-1 lg:hidden">
									<Select
										value={settingsTab}
										onValueChange={(value) => {
											const nextTab = value as ChatSettingsTab;
											setSettingsTab(nextTab);
											if (nextTab === "data-controls") {
												setImportResult(null);
											}
										}}
									>
										<SelectTrigger
											size="sm"
											className="w-full max-w-xs rounded-lg border-border/70 bg-background/60"
										>
											<SelectValue>
												<span className="flex min-w-0 items-center gap-2">
													<ChatSettingsTabIcon tab={settingsTab} />
													<span className="truncate">
														{settingsTabLabels[settingsTab]}
													</span>
												</span>
											</SelectValue>
										</SelectTrigger>
										<SelectContent align="start">
											<SelectItem value="personalization">
												<ChatSettingsTabIcon tab="personalization" />
												<span>{tUi("chatSettings.personalization")}</span>
											</SelectItem>
											<SelectItem value="data-controls">
												<ChatSettingsTabIcon tab="data-controls" />
												<span>{tUi("chatSettings.dataControls")}</span>
											</SelectItem>
											<SelectItem value="shortcuts">
												<ChatSettingsTabIcon tab="shortcuts" />
												<span>{tUi("chatSettings.shortcuts")}</span>
											</SelectItem>
											{isAdmin ? (
												<SelectItem value="admin">
													<ChatSettingsTabIcon tab="admin" />
													<span>{tUi("chatSettings.admin")}</span>
												</SelectItem>
											) : null}
										</SelectContent>
									</Select>
								</div>
				<p className="hidden text-sm font-semibold lg:block">{tUi("chatSettings.title")}</p>
								<DialogClose asChild>
									<Button
										variant="ghost"
										size="icon-sm"
										aria-label={tUi("chatSettings.close")}
										className="shrink-0"
									>
										<X className="h-4 w-4" />
									</Button>
								</DialogClose>
							</div>
							<div className="flex min-h-0 flex-1 overflow-hidden">
							<div className="hidden w-52 shrink-0 flex-col border-r border-border p-2 lg:flex">
								<Button
									variant={
										settingsTab === "personalization"
											? "secondary"
											: "ghost"
									}
									className="w-full justify-start gap-2"
									onClick={() =>
										setSettingsTab("personalization")
									}
								>
									<Paintbrush className="h-4 w-4" />
									{tUi("chatSettings.personalization")}
								</Button>
								<Button
									variant={
										settingsTab === "data-controls"
											? "secondary"
											: "ghost"
									}
									className="w-full justify-start gap-2"
									onClick={() => {
										setSettingsTab("data-controls");
										setImportResult(null);
									}}
								>
									<Database className="h-4 w-4" />
									{tUi("chatSettings.dataControls")}
								</Button>
								<Button
									variant={
										settingsTab === "shortcuts"
											? "secondary"
											: "ghost"
									}
									className="w-full justify-start gap-2"
									onClick={() => setSettingsTab("shortcuts")}
								>
									<Keyboard className="h-4 w-4" />
									{tUi("chatSettings.shortcuts")}
								</Button>
								{isAdmin && (
									<Button
										variant={
											settingsTab === "admin"
												? "secondary"
												: "ghost"
										}
										className="w-full justify-start gap-2"
										onClick={() => setSettingsTab("admin")}
									>
										<Shield className="h-4 w-4" />
										{tUi("chatSettings.admin")}
									</Button>
								)}
							</div>
							<div className="flex flex-1 flex-col overflow-hidden">
								<ScrollArea
									className="min-h-0 flex-1"
									viewportClassName="p-3 sm:p-4"
								>
									{settingsTab === "personalization" && (
										<div className="grid gap-3">
											<div className="grid gap-1">
												<p className="text-sm font-semibold text-foreground">
													{tUi("chatSettings.personalization")}
												</p>
												<p className="text-xs text-muted-foreground">
								{tUi("chatSettings.profileStorageDescription")}
												</p>
											</div>
											<div className="grid gap-2">
												<Label htmlFor="personal-name">
								{tUi("chatComposer.name")}
												</Label>
												<Input
													id="personal-name"
													value={personalization.name}
													onChange={(event) =>
														onPersonalizationChange(
															{
																...personalization,
																name: event
																	.target
																	.value,
															}
														)
													}
												placeholder={tUi("chatSettings.displayNamePlaceholder")}
												/>
											</div>
											<div className="grid gap-2">
												<Label htmlFor="personal-role">
								{tUi("chatSettings.role")}
												</Label>
												<Input
													id="personal-role"
													value={personalization.role}
													onChange={(event) =>
														onPersonalizationChange(
															{
																...personalization,
																role: event
																	.target
																	.value,
															}
														)
													}
												placeholder={tUi("chatSettings.rolePlaceholder")}
												/>
											</div>
											<div className="grid gap-2">
												<Label htmlFor="personal-notes">
								{tUi("chatSettings.notes")}
												</Label>
												<Textarea
													id="personal-notes"
													value={
														personalization.notes
													}
													onChange={(event) =>
														onPersonalizationChange(
															{
																...personalization,
																notes: event
																	.target
																	.value,
															}
														)
													}
												placeholder={tUi("chatSettings.personalInstructionsPlaceholder")}
													rows={3}
												/>
											</div>
											<div className="grid gap-2">
												<Label htmlFor="accent-color">
								{tUi("chatSettings.accentColor")}
												</Label>
												<Select
													value={
														selectedAccentSelectValue
													}
													onValueChange={
														handleAccentSelectValueChange
													}
												>
													<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
														<SelectTrigger
															id="accent-color"
															className="w-full sm:w-44"
														>
										<SelectValue placeholder={tUi("select.color")}>
																<span className="flex items-center gap-2">
																	<AccentColorSwatch
																		unknown={
																			isCustomAccentSelected &&
																			!customAccentColor
																		}
																		color={
																			selectedAccentColor?.value ??
																			customAccentPickerValue
																		}
																	/>
																	{
																		selectedAccentColor?.label
																	}
																</span>
															</SelectValue>
														</SelectTrigger>
														{isCustomAccentSelected ? (
															<div className="flex min-w-0 flex-1 items-center gap-2">
																<Input
																	value={
																		customAccentColor ??
																		customAccentDraft
																	}
																	onChange={(
																		event
																	) =>
																		handleCustomAccentDraftChange(
																			event
																				.target
																				.value
																		)
																	}
																	onBlur={() => {
																		const normalizedValue =
																			normalizeHexColor(
																				customAccentDraft
																			);

																		setCustomAccentDraft(
																			normalizedValue ??
																				personalization.accentColor
																		);
																	}}
																	placeholder="#111111"
											aria-label={tUi("accessibility.customAccentHexColor")}
																	className="min-w-0 flex-1 font-mono text-xs"
																/>
																<Popover>
																	<PopoverTrigger
																		asChild
																	>
																		<Button
																			type="button"
																			variant="outline"
																			size="icon"
												aria-label={tUi("accessibility.chooseCustomAccentColor")}
																			className="h-8 w-10 shrink-0 rounded-md"
																		>
																			<AccentColorSwatch
																				unknown={
																					!customAccentColor
																				}
																				color={
																					customAccentColor ??
																					customAccentPickerValue
																				}
																				className="h-4 w-4"
																			/>
																		</Button>
																	</PopoverTrigger>
																	<PopoverContent
																		align="end"
																		className="w-64 gap-3 p-3"
																	>
																		<PopoverHeader>
																			<PopoverTitle className="text-sm">
												{tUi("chatSettings.customAccent")}
																			</PopoverTitle>
																		</PopoverHeader>
																		<ColorPicker
																			value={
																				customAccentPickerValue
																			}
																			onChange={
																				handleCustomAccentDraftChange
																			}
																		/>
																	</PopoverContent>
																</Popover>
															</div>
														) : null}
													</div>
												<SelectContent>
														{ACCENT_COLORS.map(
															(color) => (
																<SelectItem
																	key={
																		color.value
																	}
																	value={
																		color.value
																	}
																>
																	<span className="flex items-center gap-2">
																		<AccentColorSwatch
																			color={
																				color.value
																			}
																		/>
																		{
																			color.label
																		}
																	</span>
																</SelectItem>
															)
														)}
														<SelectItem
															value={
																CUSTOM_ACCENT_SELECT_VALUE
															}
														>
															<span className="flex items-center gap-2">
																<AccentColorSwatch
																	unknown={
																		!customAccentColor
																	}
																	color={
																		customAccentColor ??
																		undefined
																	}
																/>
																{tUi("select.custom")}
															</span>
														</SelectItem>
												</SelectContent>
											</Select>
										</div>
										<div className="grid gap-2">
											<Label htmlFor="new-chat-model-preference">
												{tUi("chatSettings.newChats")}
											</Label>
											<Select
												value={newChatModelPreference}
												onValueChange={(value) =>
													onNewChatModelPreferenceChange(
														value as NewChatModelPreference,
													)
												}
											>
												<SelectTrigger
													id="new-chat-model-preference"
													className="w-full sm:w-64"
												>
													<SelectValue>
														{newChatModelPreference === "selected"
										? tUi("chat.keepSelectedModels")
										: tUi("chat.startWithoutModels")}
													</SelectValue>
												</SelectTrigger>
												<SelectContent>
													<SelectItem value="blank">
									{tUi("chat.startWithoutModels")}
													</SelectItem>
													<SelectItem value="selected">
									{tUi("chat.keepSelectedModels")}
													</SelectItem>
												</SelectContent>
											</Select>
											<p className="text-xs text-muted-foreground">
												{tUi("chatSettings.newChatsDescription")}
											</p>
										</div>
									</div>
									)}
									{settingsTab === "data-controls" && (
										<div className="grid gap-3">
											<div className="grid gap-1">
												<p className="text-sm font-semibold text-foreground">
													{tUi("chatSettings.dataControls")}
												</p>
												<p className="text-xs text-muted-foreground">
													{tUi("chatSettings.dataTransferDescription")}
												</p>
											</div>
											<div className="flex items-center justify-between rounded-lg border border-border px-3 py-3">
												<div>
													<p className="text-sm font-medium text-foreground">
										{tUi("chatSettings.exportChats")}
													</p>
													<p className="text-xs text-muted-foreground">
										{tUi("chatSettings.downloadAllChats")}
													</p>
												</div>
												<Button
													type="button"
													variant="outline"
													size="sm"
													onClick={onExportChats}
												>
										{tUi("chatSettings.export")}
												</Button>
											</div>
											<div className="flex items-center justify-between rounded-lg border border-border px-3 py-3">
												<div>
													<p className="text-sm font-medium text-foreground">
										{tUi("chatSettings.importChats")}
													</p>
													<p className="text-xs text-muted-foreground">
										{tUi("chatSettings.uploadExportedChats")}
													</p>
												</div>
												<Button
													type="button"
													variant="outline"
													size="sm"
													onClick={() => {
														const input = document.createElement('input');
														input.type = 'file';
														input.accept = '.json';
														input.onchange = async (event) => {
															const file = (event.target as HTMLInputElement).files?.[0];
															if (!file) return;

															setImportResult(null); // Clear previous result

															try {
																const text = await file.text();
																const data = JSON.parse(text);

																if (!data.chats || !Array.isArray(data.chats)) {
													throw new Error(tUi("chatSettings.invalidImportFormat"));
																}

																const { upsertChat } = await import("@/lib/indexeddb/chats");
																const chats: any[] = data.chats;
																let importedCount = 0;
																let skippedCount = 0;
																const skippedReasons: string[] = [];

																// Validate and import each chat individually
																for (let i = 0; i < chats.length; i++) {
																	const chat = chats[i];
																	let isValid = true;
																	const reasons: string[] = [];

																	if (!chat.id || typeof chat.id !== 'string') {
																		isValid = false;
																		reasons.push('missing or invalid id');
																	}
																	if (!chat.title || typeof chat.title !== 'string') {
																		isValid = false;
																		reasons.push('missing or invalid title');
																	}
																	if (!chat.modelId || typeof chat.modelId !== 'string') {
																		isValid = false;
																		reasons.push('missing or invalid modelId');
																	}
																	if (!chat.createdAt || typeof chat.createdAt !== 'string') {
																		isValid = false;
																		reasons.push('missing or invalid createdAt');
																	}
																	if (!chat.updatedAt || typeof chat.updatedAt !== 'string') {
																		isValid = false;
																		reasons.push('missing or invalid updatedAt');
																	}
																	if (!Array.isArray(chat.messages)) {
																		isValid = false;
																		reasons.push('missing or invalid messages array');
																	}
																	if (!chat.settings || typeof chat.settings !== 'object') {
																		isValid = false;
																		reasons.push('missing or invalid settings');
																	}

																	if (isValid) {
																		try {
																			await upsertChat(chat);
																			importedCount++;
																		} catch (error) {
																			skippedCount++;
																			skippedReasons.push(`Chat ${i + 1}: Failed to save - ${error instanceof Error ? error.message : 'Unknown error'}`);
																		}
																	} else {
																		skippedCount++;
																		skippedReasons.push(`Chat ${i + 1}: ${reasons.join(', ')}`);
																	}
																}

																if (importedCount > 0) {
																	setImportResult({
														message:
															skippedCount > 0
															? tUi("chatSettings.importSuccessWithSkipped", {
																	imported: importedCount,
																	skipped: skippedCount,
																})
															: tUi("chatSettings.importSuccess", { count: importedCount }),
																		type: "success"
																	});
																	// Refresh the page to show imported chats
																	setTimeout(() => window.location.reload(), 1500);
																} else if (skippedCount > 0) {
																	setImportResult({
														message: tUi("chatSettings.allChatsSkipped", { count: skippedCount }),
																		type: "error"
																	});
																} else {
																	setImportResult({
														message: tUi("chatSettings.noChatsInFile"),
																		type: "info"
																	});
																}

																if (skippedCount > 0) {
																	console.warn("Skipped chats:", skippedReasons);
																}
															} catch (error) {
																console.error("Import error:", error);
																setImportResult({
														message: tUi("chatSettings.importFailed", {
														error: tUi("chatSettings.unknownError"),
													}),
																	type: "error"
																});
															}
														};
														input.click();
													}}
												>
									{tUi("chatSettings.import")}
												</Button>
											</div>
											{importResult && (
												<Callout
													tone={
														importResult.type === 'success'
															? 'success'
															: importResult.type === 'error'
															? 'critical'
															: 'info'
													}
													role={importResult.type === 'error' ? 'alert' : 'status'}
												>
													{importResult.message}
												</Callout>
											)}
										</div>
									)}
									{settingsTab === "shortcuts" && (
										<div className="grid gap-4">
											<div className="grid gap-1">
												<p className="text-sm font-semibold text-foreground">
													{tUi("chatSettings.shortcutsHeading")}
												</p>
												<p className="text-xs text-muted-foreground">
								{tUi("chatSettings.shortcutActionsDescription")}
												</p>
											</div>
											<ChatShortcutReference />
										</div>
									)}
									{settingsTab === "admin" && isAdmin && (
										<div className="grid gap-3">
											<div className="grid gap-1">
												<p className="text-sm font-semibold text-foreground">
													{tUi("chatSettings.admin")}
												</p>
												<p className="text-xs text-muted-foreground">
								{tUi("chatSettings.gatewayDiagnosticsDescription")}
												</p>
											</div>
											<div className="grid gap-3 rounded-lg border border-border px-3 py-3">
												<div className="grid gap-1">
													<p className="text-sm font-medium">
									{tUi("chatSettings.apiTarget")}
													</p>
													<p className="text-xs text-muted-foreground">
									{tUi("chatSettings.apiTargetDescription")}
													</p>
												</div>
												<div className="grid gap-2">
													<Label htmlFor="api-target">
										{tUi("chatSettings.environment")}
													</Label>
													<Select
														value={apiTargetValue}
														onValueChange={(value) => {
															if (
																value ===
																CUSTOM_API_SELECT_VALUE
															) {
																setApiTargetValueOverride(
																	CUSTOM_API_SELECT_VALUE,
																);
																onApiTargetChange("custom");
																return;
															}
															setApiTargetValueOverride(
																null,
															);
															onApiTargetChange(
																value as ChatApiTarget,
															);
															if (value !== "custom") {
																onBaseUrlChange("");
															}
														}}
													>
														<SelectTrigger id="api-target">
										<SelectValue placeholder={tUi("select.apiTarget")} />
														</SelectTrigger>
														<SelectContent>
															<SelectItem value="default">
											{tUi("select.appDefault")}
															</SelectItem>
													<SelectItem value="public">
									{tUi("select.publicApi")}
													</SelectItem>
													{STAGING_CHAT_API_BASE_URL && (
														<SelectItem value="staging">
											{tUi("select.stagingApi")}
														</SelectItem>
													)}
															<SelectItem
																value="local"
															>
											{tUi("select.localApi")}
															</SelectItem>
															<SelectItem
																value={
																	CUSTOM_API_SELECT_VALUE
																}
															>
											{tUi("select.custom")}
															</SelectItem>
														</SelectContent>
													</Select>
												</div>
												<div className="grid gap-2">
													<Label htmlFor="api-base-url">
									{tUi("chatSettings.baseUrl")}
													</Label>
													<Input
														id="api-base-url"
														value={
															apiTarget === "custom"
																? baseUrl
																: effectiveBaseUrl
														}
														onChange={(event) => {
															setApiTargetValueOverride(
																null,
															);
															onApiTargetChange("custom");
															onBaseUrlChange(
																event.target.value,
															);
														}}
														placeholder={
															LOCAL_CHAT_API_BASE_URL
														}
														disabled={
															apiTarget !== "custom"
														}
														className="font-mono text-xs"
													/>
													<p className="text-xs text-muted-foreground">
									{tUi("chatSettings.currentTarget")}{" "}
														<span className="font-mono">
															{effectiveBaseUrl}
														</span>
													</p>
												</div>
											</div>
											<div className="flex items-center justify-between rounded-lg border border-border px-3 py-3">
												<div>
													<p className="text-sm font-medium">
									{tUi("chatSettings.debugMode")}
													</p>
													<p className="text-xs text-muted-foreground">
									{tUi("chatSettings.debugHeadersDescription")}
													</p>
												</div>
												<Switch
													checked={debugEnabled}
													onCheckedChange={
														onDebugChange
													}
												/>
											</div>
										</div>
									)}
								</ScrollArea>
								<div className="border-t border-border px-3 py-3 sm:px-4">
									<div className="flex justify-end">
										<Button onClick={onSaveSettings}>
						{tChat("save")}
										</Button>
									</div>
								</div>
							</div>
						</div>
					</div>
					</DialogContent>
				</Dialog>
			</div>
		</header>
	);
}
