// Suggested realtime models shown before one is chosen.
import { useTranslations } from "@/i18n/react";
import { Logo } from "@/components/Logo";
import type { RealtimeModel, SetState } from "./realtimeTypes";
import { isGptLiveModel, billingLabel } from "./realtimeCatalog";

type RealtimeModelSuggestionsProps = {
	suggestedModels: RealtimeModel[];
	setSelectedModelId: SetState<string | null>;
};

export function RealtimeModelSuggestions({
	suggestedModels,
	setSelectedModelId,
}: RealtimeModelSuggestionsProps) {
	const tCopy = useTranslations("SettingsUI.chatGaps");
	const t = useTranslations("Product.chatRooms");
	return (
		<div className="my-auto w-full max-w-3xl shrink-0">
			<div className="mb-5 text-center">
				<p className="text-sm font-medium">{t("chooseRealtimeModel")}</p>
				<p className="mt-1 text-sm text-muted-foreground">
					{t("liveVoiceModelPrompt")}
				</p>
			</div>
			<div className="grid gap-3 md:grid-cols-3">
				{suggestedModels.map((model) => (
					<button
						key={model.id}
						type="button"
						onClick={() => setSelectedModelId(model.id)}
					className="group min-h-32 rounded-md border border-border bg-background px-4 py-3 text-left transition hover:border-foreground/30 hover:bg-muted/30"
					>
						<div className="flex items-center gap-2">
							<Logo
								id={model.logoId}
								alt={model.providerLabel}
								width={18}
								height={18}
								className="shrink-0 rounded"
							/>
							<span className="truncate text-sm font-medium">
								{model.providerLabel}
							</span>
						</div>
						<p className="mt-3 line-clamp-2 text-sm font-semibold leading-5">
							{model.label.replace(`${model.providerLabel} `, "")}
						</p>
						<p className="mt-2 text-xs text-muted-foreground">
							{isGptLiveModel(model) ? tCopy("liveBillingMeter") : billingLabel(model.provider, model.providerLabel, (key, values) => t(key as never, values as never))} / {t("realtimeVoicesCount", { count: model.voices.length })}
						</p>
					</button>
				))}
			</div>
		</div>
	);
}
