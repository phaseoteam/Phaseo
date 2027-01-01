// Realtime side panel with the live transcript and recent diagnostics.
import { useTranslations } from "@/i18n/react";
import { cn } from "@/lib/utils";
import { RoomResponseTimestamp } from "@/components/(chat)/RoomResponseTimestamp";
import type { RefObject } from "react";
import type { TranscriptLine, RealtimeDiagnosticLog } from "./realtimeTypes";

type RealtimeTranscriptPanelProps = {
	compact?: boolean;
	transcript: TranscriptLine[];
	transcriptEndRef: RefObject<HTMLDivElement | null>;
	diagnosticLogs: RealtimeDiagnosticLog[];
};

export function RealtimeTranscriptPanel({
	compact,
	transcript,
	transcriptEndRef,
	diagnosticLogs,
}: RealtimeTranscriptPanelProps) {
	const t = useTranslations("Product.chatRooms");
	const Diagnostics = compact ? "details" : "div";
	return (
		<aside className="flex min-h-0 flex-col bg-muted/10">
			<div className="border-b border-border px-4 py-3">
				<p className="text-sm font-medium">{t("liveTranscript")}</p>
				{!compact && <p className="mt-1 text-xs text-muted-foreground">
					{t("transcriptHelp")}
				</p>}
			</div>
			<div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
				{transcript.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{t("sessionEventsEmpty")}
					</p>
				) : (
					transcript.map((line) => (
						<div
							key={line.id}
							className={cn(
								"group/response rounded-md px-3 py-2 text-sm",
								line.role === "assistant"
									? "bg-transparent"
									: line.role === "user"
										? "border border-border bg-background"
										: "border border-border bg-muted/30 text-muted-foreground",
							)}
						>
							<p className="mb-1 text-[11px] font-medium uppercase tracking-normal text-muted-foreground">
								{line.role}
							</p>
							<p className="whitespace-pre-wrap leading-6">{line.text}</p>
							<RoomResponseTimestamp createdAt={line.createdAt} className="mt-1 block" />
						</div>
					))
				)}
				<div ref={transcriptEndRef} aria-hidden="true" />
			</div>
			<Diagnostics className="max-h-full overflow-auto border-t border-border">
				{compact ? <summary className="cursor-pointer px-4 py-3 text-xs text-muted-foreground">{t("realtimeDiagnostics")}</summary> : (
				<div className="border-b border-border px-4 py-3">
					<p className="text-sm font-medium">{t("realtimeDiagnostics")}</p>
					<p className="mt-1 text-xs text-muted-foreground">
						{t("recentProviderEvents")}
					</p>
				</div>)}
				<div className="max-h-64 space-y-2 overflow-y-auto px-4 py-3">
					{diagnosticLogs.length === 0 ? (
						<p className="text-xs text-muted-foreground">
							{t("noDiagnostics")}
						</p>
					) : (
						diagnosticLogs.map((log) => (
							<div
								key={log.id}
								className={cn(
									"rounded-lg border px-3 py-2 text-xs",
									log.level === "error"
										? "border-destructive/30 bg-destructive/10 text-destructive"
										: log.level === "warning"
											? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
											: "border-border bg-background text-muted-foreground",
								)}
							>
								<div className="flex items-center justify-between gap-2">
									<span className="font-medium text-foreground">
										{log.message}
									</span>
									<span>{log.at}</span>
								</div>
								{log.detail ? (
									<pre className="mt-2 max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-2 font-mono text-[11px] leading-4 text-muted-foreground">
										{log.detail}
									</pre>
								) : null}
							</div>
						))
					)}
				</div>
			</Diagnostics>
		</aside>
	);
}
