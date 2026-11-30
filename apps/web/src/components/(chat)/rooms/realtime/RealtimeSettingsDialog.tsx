// Realtime room settings dialog: orb style, system prompt, thinking level and GPT Live options.
import { useTranslations } from "@/i18n/react";
import { Check, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { LiveSettings, type LiveSettingsValue } from "../LiveSettings";
import type { RealtimeOrbMode, GoogleThinkingLevel } from "./realtimeTypes";

export function RealtimeSettingsDialog({
	liveSettings,
	onLiveSettingsChange,
	open,
	onOpenChange,
	orbMode,
	onOrbModeChange,
	systemPrompt,
	defaultSystemPrompt,
	onSystemPromptChange,
	showThinkingLevel,
	thinkingLevel,
	onThinkingLevelChange,
}: {
	liveSettings?: LiveSettingsValue;
	onLiveSettingsChange: (settings: LiveSettingsValue) => void;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	orbMode: RealtimeOrbMode;
	onOrbModeChange: (mode: RealtimeOrbMode) => void;
	systemPrompt: string;
	defaultSystemPrompt: string;
	onSystemPromptChange: (prompt: string) => void;
	showThinkingLevel: boolean;
	thinkingLevel: GoogleThinkingLevel;
	onThinkingLevelChange: (level: GoogleThinkingLevel) => void;
}) {
	const tCopy = useTranslations("SettingsUI.chatGaps");
	const t = useTranslations("Product.chatRooms");
	const orbOptions: Array<{
		value: RealtimeOrbMode;
		label: string;
		description: string;
	}> = [
		{
			value: "simple",
			label: t("lightweightOrb"),
			description: t("lightweightOrbDescription"),
		},
		{
			value: "persona",
			label: t("richPersona"),
			description: t("richPersonaDescription"),
		},
		{
			value: "off",
			label: t("visualOff"),
			description: t("noCentralVisual"),
		},
	];
	const thinkingOptions: Array<{ value: GoogleThinkingLevel; label: string }> = [
		{ value: "low", label: tCopy("copyLow") },
		{ value: "medium", label: tCopy("copyMedium") },
		{ value: "high", label: tCopy("copyHigh") },
	];

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="overflow-hidden p-0 md:max-h-[440px] md:max-w-[680px]">
				<DialogTitle className="sr-only">{t("realtimeSettings")}</DialogTitle>
				<DialogDescription className="sr-only">
					{t("realtimeSettingsDescription")}
				</DialogDescription>
				<div className="flex h-[min(440px,calc(100dvh-2rem))] flex-1 overflow-hidden">
					<div className="hidden w-48 shrink-0 flex-col border-r border-border p-2 md:flex">
						<Button
							type="button"
							variant="secondary"
							className="w-full justify-start gap-2"
						>
							<Settings className="h-4 w-4" />
							{t("model")}
						</Button>
					</div>
					<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
						<div className="border-b border-border px-4 py-3 md:hidden">
							<Button
								type="button"
								size="sm"
								variant="secondary"
								className="gap-2"
							>
								<Settings className="h-4 w-4" />
								{t("model")}
							</Button>
						</div>
						<ScrollArea className="min-h-0 flex-1" viewportClassName="overscroll-contain" viewportProps={{ role: "region", "aria-label": tCopy("realtimeSettingsContent"), tabIndex: 0 }}>
							<div className="grid gap-4 p-4">
								<div className="grid gap-1">
									<p className="text-sm font-semibold text-foreground">{t("model")}</p>
									<p className="text-xs text-muted-foreground">
										{t("appliesNextRealtimeSession")}
									</p>
								</div>
								<div className="grid gap-2 rounded-lg border border-border bg-background p-3">
									<div className="flex items-center justify-between gap-3">
										<Label htmlFor="realtime-system-prompt">{t("systemPrompt")}</Label>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											className="h-7 px-2 text-xs"
											onClick={() => onSystemPromptChange("")}
											disabled={!systemPrompt.trim()}
										>
											{t("reset")}
										</Button>
									</div>
									<Textarea
										id="realtime-system-prompt"
										value={systemPrompt}
										placeholder={defaultSystemPrompt}
										onChange={(event) => onSystemPromptChange(event.target.value)}
										className="min-h-28 resize-none text-sm"
									/>
									<p className="text-xs text-muted-foreground">
										{systemPrompt.trim() ? t("customPrompt") : defaultSystemPrompt}
									</p>
								</div>
								{liveSettings ? <LiveSettings value={liveSettings} onChange={onLiveSettingsChange} /> : null}
								{showThinkingLevel ? (
									<div className="grid gap-2 rounded-lg border border-border bg-background p-3">
										<Label>{tCopy("reasoningLevel")}</Label>
										<div className="grid grid-cols-3 gap-2">
											{thinkingOptions.map((option) => (
												<Button
													key={option.value}
													type="button"
													variant={thinkingLevel === option.value ? "secondary" : "outline"}
													onClick={() => onThinkingLevelChange(option.value)}
												>
													{option.label}
												</Button>
											))}
										</div>
									</div>
								) : null}
								<div className="grid gap-1">
									<p className="text-sm font-semibold text-foreground">{t("display")}</p>
									<p className="text-xs text-muted-foreground">
										{t("storedLocallyForBrowser")}
									</p>
								</div>
								<div className="grid gap-2 rounded-lg border border-border bg-background p-3">
									<Label>{t("voiceVisual")}</Label>
									<div className="grid gap-2">
										{orbOptions.map((option) => (
											<button
												key={option.value}
												type="button"
												aria-pressed={orbMode === option.value}
												className={cn(
													"flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-left transition-colors",
													orbMode === option.value
														? "border-foreground/20 bg-muted"
														: "border-border hover:bg-muted/50",
												)}
												onClick={() => onOrbModeChange(option.value)}
											>
												<span className="grid gap-1">
													<span className="text-sm font-medium">{option.label}</span>
													<span className="text-xs leading-5 text-muted-foreground">
														{option.description}
													</span>
												</span>
												{orbMode === option.value ? (
													<Check className="mt-0.5 h-4 w-4 shrink-0 text-foreground/70" />
												) : (
													<span className="h-4 w-4 shrink-0" aria-hidden="true" />
												)}
											</button>
										))}
									</div>
								</div>
							</div>
						</ScrollArea>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
}
