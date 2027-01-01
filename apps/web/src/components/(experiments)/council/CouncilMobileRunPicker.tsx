// Small-screen run picker and new-run button for the Council screen.
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { useTranslations } from "@/i18n/react";
import { ChevronDown, Check, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ExperimentsCouncilRunRecord } from "@/lib/indexeddb/experimentsCouncil";
import { cn } from "@/lib/utils";
import type { SetState } from "./councilTypes";
import type { CouncilRunActions } from "./useCouncilRunActions";
import type { CouncilRunView } from "./useCouncilRunView";

type CouncilMobileRunPickerProps = {
	mobileRunPickerOpen: boolean;
	setMobileRunPickerOpen: SetState<boolean>;
	mobileRunTriggerLabel: string;
	runs: ExperimentsCouncilRunRecord[];
	selectedRunId: number | null;
	translatedStatus: CouncilRunView["translatedStatus"];
	openRunById: CouncilRunActions["openRunById"];
};

export function CouncilMobileRunPicker({
	mobileRunPickerOpen,
	setMobileRunPickerOpen,
	mobileRunTriggerLabel,
	runs,
	selectedRunId,
	translatedStatus,
	openRunById,
}: CouncilMobileRunPickerProps) {
	const formatRunTime = useDisplayFormatters().dateTime;
	const t = useTranslations("Product.experimentsCouncil");
	return (
		<div className="mb-4 flex items-center gap-2 md:hidden">
			<Popover open={mobileRunPickerOpen} onOpenChange={setMobileRunPickerOpen}>
				<PopoverTrigger asChild>
					<Button
						type="button"
						variant="outline"
						className="h-9 min-w-0 flex-1 justify-between"
					>
						<span className="truncate text-sm">{mobileRunTriggerLabel}</span>
						<ChevronDown className="ml-2 h-4 w-4 shrink-0 text-muted-foreground" />
					</Button>
				</PopoverTrigger>
				<PopoverContent align="start" className="w-[min(92vw,420px)] p-0">
					<Command>
					<CommandInput placeholder={t("searchCouncilRuns")} />
						<CommandList>
							<CommandEmpty>{t("noStoredRuns")}</CommandEmpty>
							<CommandGroup heading={t("recentRuns")}>
								{runs.map((run) => (
									<CommandItem
										key={`mobile-run-${run.id}`}
							value={`${run.originalPrompt} ${translatedStatus(run.status)} ${formatRunTime(run.createdAt)}`}
										onSelect={() => {
											if (run.id == null) return;
											setMobileRunPickerOpen(false);
											openRunById(run.id);
										}}
									>
										<div className="min-w-0 flex-1">
											<p className="truncate text-xs font-medium">{run.originalPrompt}</p>
											<p className="text-[10px] text-muted-foreground">
												{translatedStatus(run.status)} - {formatRunTime(run.createdAt)}
											</p>
										</div>
										<Check
											className={cn(
												"ml-2 h-3.5 w-3.5",
												run.id === selectedRunId ? "opacity-100" : "opacity-0",
											)}
										/>
									</CommandItem>
								))}
							</CommandGroup>
						</CommandList>
					</Command>
				</PopoverContent>
			</Popover>
			<Button
				type="button"
				variant="outline"
				size="icon"
				className="h-9 w-9 shrink-0"
				aria-label={t("newCouncilRun")}
				onClick={() => {
					setMobileRunPickerOpen(false);
					openRunById(null);
				}}
			>
				<Plus className="h-4 w-4" />
			</Button>
		</div>
	);
}
