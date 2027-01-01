// Realtime session overview: the persona, elapsed time, cost, budget and errors.
import { useTranslations } from "@/i18n/react";
import { Link } from "@/i18n/navigation";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { BadgeDollarSign, Clock3, Volume2 } from "lucide-react";
import { Callout } from "@/components/ui/callout";
import type { PersonaState } from "@/components/ai-elements/persona";
import { LiveUsageDetails } from "../LiveSettings";
import { MONEY_LOCALE } from "@/lib/displayPreferences";
import NumberFlow from "@number-flow/react";
import type {
	SessionStatus,
	RealtimeVoiceOption,
	RealtimeModel,
	RealtimeSessionResponse,
	RealtimeBudgetState,
	RealtimeLiveUsage,
	RealtimeLedger,
} from "./realtimeTypes";
import { RealtimePersona, PersonaLoadingPlaceholder, LightweightRealtimeOrb } from "./RealtimeOrb";
import { StatCard } from "./RealtimeStatCard";
import { isGptLiveModel } from "./realtimeCatalog";
import { formatDuration } from "./realtimeSessionUtils";

type RealtimeSessionOverviewProps = {
	compact?: boolean;
	selectedModel: RealtimeModel;
	selectedVoice: RealtimeVoiceOption | null;
	elapsedMs: number;
	error: string | null;
	persona: {
		personaState: PersonaState;
		personaMountReady: boolean;
		showOrb: boolean;
		showSimpleOrb: boolean;
		personaLabel: string;
	};
	billing: {
		costLabel: string;
		displayedCostUsd: number;
		ledger: RealtimeLedger | null;
		liveUsage: RealtimeLiveUsage | null;
		billingSessionId: string | null;
		billingReadFailed: boolean;
		status: SessionStatus;
		sessionBilling: RealtimeSessionResponse["billing"] | null;
		reservedBudgetUsd: number;
		remainingBudgetUsd: number;
		budgetState: RealtimeBudgetState;
	};
};

export function RealtimeSessionOverview({
	compact,
	selectedModel,
	selectedVoice,
	elapsedMs,
	error,
	persona,
	billing,
}: RealtimeSessionOverviewProps) {
	const tCopy = useTranslations("SettingsUI.chatGaps");
	const t = useTranslations("Product.chatRooms");
	const format = useDisplayFormatters();
	const formatElapsedSeconds = (ms: number) =>
		`${format.number(Math.floor(ms / 1000), { notation: "standard" })}s`;
	const {
		personaState,
		personaMountReady,
		showOrb,
		showSimpleOrb,
		personaLabel,
	} = persona;
	const {
		costLabel,
		displayedCostUsd,
		ledger,
		liveUsage,
		billingSessionId,
		billingReadFailed,
		status,
		sessionBilling,
		reservedBudgetUsd,
		remainingBudgetUsd,
		budgetState,
	} = billing;
	return (
		<div className={compact ? "my-auto flex w-full flex-col items-center gap-2" : "my-auto flex w-full max-w-3xl shrink-0 flex-col items-center gap-5"}>
			<div className="flex flex-col items-center gap-3">
				{showOrb ? (
					<div className={compact ? "relative flex size-24 items-center justify-center" : "relative flex h-56 w-56 items-center justify-center"}>
						{showSimpleOrb ? (
							<LightweightRealtimeOrb
								state={personaState}
								className={compact ? "size-24" : "h-44 w-44"}
							/>
						) : personaMountReady ? (
							<RealtimePersona
								variant="mana"
								state={personaState}
								className={compact ? "size-24" : "h-56 w-56"}
							/>
						) : (
							<PersonaLoadingPlaceholder className={compact ? "size-24" : "h-56 w-56"} />
						)}
					</div>
				) : (
				<div className="flex min-h-24 w-full max-w-sm items-center justify-center rounded-md border border-border bg-muted/20 px-6 py-5">
						<div className="flex items-center gap-3">
							<div className="flex h-9 w-9 items-center justify-center rounded-full bg-background ring-1 ring-border">
								<Volume2 className="h-4 w-4 text-muted-foreground" />
							</div>
							<div className="min-w-0">
								<p className="text-sm font-medium">{personaLabel}</p>
								<p className="truncate text-xs text-muted-foreground">
									{selectedModel.label}
								</p>
							</div>
						</div>
					</div>
				)}
				<div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
					<span className="font-medium text-foreground">{personaLabel}</span>
					{!compact && <span>{selectedModel.label}</span>}
					{!compact && <span>{t("voice")}: {selectedVoice?.label ?? selectedVoice?.id}</span>}
				</div>
			</div>

			{compact ? <div className="flex w-full justify-between rounded-md bg-muted/60 px-3 py-2 text-xs tabular-nums">
				<span>{t("realtimeTime")} · {formatDuration(elapsedMs)}</span>
				<span>{costLabel} · {format.number(displayedCostUsd, { style: "currency", currency: "USD", maximumFractionDigits: 6 })}</span>
			</div> : <div className="grid w-full gap-3 sm:grid-cols-2">
				<StatCard icon={<Clock3 className="h-3.5 w-3.5" />} label={t("realtimeTime")}>
					<span className="tabular-nums">{formatDuration(elapsedMs)}</span>
					<span className="ml-2 text-sm font-normal text-muted-foreground">
						({formatElapsedSeconds(elapsedMs)})
					</span>
				</StatCard>
				<StatCard
					icon={<BadgeDollarSign className="h-3.5 w-3.5" />}
					label={costLabel}
				>
					<NumberFlow
						value={displayedCostUsd}
						locales={MONEY_LOCALE}
						format={{
							style: "currency",
							currency: "USD",
							minimumFractionDigits: 2,
							maximumFractionDigits: 6,
						}}
					/>
				</StatCard>
			</div>}

			{isGptLiveModel(selectedModel) && <p className="text-sm text-muted-foreground">
				{tCopy("livePrice", { voice: new Intl.NumberFormat(MONEY_LOCALE, { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 4 }).format((ledger?.pricing_lines?.filter((line) => line.component === "voice").reduce((sum, line) => sum + (line.line_nanos ?? 0), 0) ?? liveUsage?.voice_nanos ?? 0) / 1e9), backend: new Intl.NumberFormat(MONEY_LOCALE, { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 4 }).format((ledger?.pricing_lines?.filter((line) => line.component === "backend").reduce((sum, line) => sum + (line.line_nanos ?? 0), 0) ?? liveUsage?.backend_nanos ?? 0) / 1e9), tools: new Intl.NumberFormat(MONEY_LOCALE, { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 4 }).format((ledger?.pricing_lines?.filter((line) => line.component === "tool").reduce((sum, line) => sum + (line.line_nanos ?? 0), 0) ?? liveUsage?.tool_nanos ?? 0) / 1e9) })}
			</p>}
			{isGptLiveModel(selectedModel) && <LiveUsageDetails usage={liveUsage || ledger?.usage ? { ...ledger?.usage, ...liveUsage?.usage } : undefined} pending={liveUsage?.pending_response_count} />}
			{billingSessionId && <p className="text-sm text-muted-foreground">
				{billingReadFailed ? tCopy("billingUnavailable") + " " : !ledger || ((status === "ended" || status === "error") && ledger.final_cost_nanos == null && ledger.status !== "billing_unresolved") ? tCopy("finalizingBilling") + " " : ""}
				{ledger?.status === "billing_unresolved" ? tCopy("reviewBilling") + " " : ""}
				<Link className="underline" href="/settings/usage/logs/realtime">{tCopy("viewSessionBilling")}</Link>
			</p>}
			{sessionBilling ? (
				<div className="grid w-full gap-3 sm:grid-cols-2">
					<StatCard
						icon={<BadgeDollarSign className="h-3.5 w-3.5" />}
						label={t("realtimeHeld")}
					>
						<NumberFlow
							value={reservedBudgetUsd}
							locales={MONEY_LOCALE}
							format={{
								style: "currency",
								currency: "USD",
								minimumFractionDigits: 2,
								maximumFractionDigits: 2,
							}}
						/>
					</StatCard>
					<StatCard
						icon={<BadgeDollarSign className="h-3.5 w-3.5" />}
						label={ledger?.final_cost_nanos != null ? t("realtimeReleased") : t("realtimeRemaining")}
					>
						<NumberFlow
							value={ledger?.final_cost_nanos != null ? ledger.released_nanos / 1e9 : remainingBudgetUsd}
							locales={MONEY_LOCALE}
							format={{
								style: "currency",
								currency: "USD",
								minimumFractionDigits: 2,
								maximumFractionDigits: 6,
							}}
						/>
					</StatCard>
				</div>
			) : null}

			{budgetState !== "normal" ? (
				<Callout tone="warning" role="status" className="w-full">
					{budgetState === "extension_needed"
						? t("realtimeBudgetExtensionWarning")
						: t("realtimeBudgetExhaustedWarning")}
				</Callout>
			) : null}

			{error ? (
				<Callout tone="critical" role="alert" className="w-full">
					{error}
				</Callout>
			) : null}
		</div>
	);
}
