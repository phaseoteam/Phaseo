import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useLocale, useTranslations } from "@/i18n/react";
import { getBrowserAccessToken } from "@/lib/fetchers/internal/accountAuthClient";
import { fetchInternalWebApi } from "@/lib/web-api/client";
import type { ChatSample } from "../../../../../../api/src/core/fake-provider-operations";

export function summarizeChatSamples(rows: ChatSample[]) {
	const success = rows.filter(row => row.status < 400 && !row.cancelled);
	const streams = success.filter(row => row.stream && row.firstMs !== null && row.outputTokens > 1 && row.durationMs > row.firstMs);
	const seconds = streams.reduce((total, row) => total + row.durationMs - row.firstMs!, 0) / 1000;
	return {
		rate: rows.length ? success.length / rows.length : null,
		first: streams.length ? Math.round(streams.reduce((n, row) => n + row.firstMs!, 0) / streams.length) : null,
		tps: seconds ? streams.reduce((n, row) => n + row.outputTokens - 1, 0) / seconds : null,
	};
}

export function FakeChatActivity() {
	const t = useTranslations("SettingsUI.providerDashboard.hub.requestTest");
	const hub = useTranslations("SettingsUI.providerDashboard.hub");
	const locale = useLocale();
	const [rows, setRows] = useState<ChatSample[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [refresh, setRefresh] = useState(0);
	const [model, setModel] = useState("");
	useEffect(() => {
		const abort = new AbortController();
		const update = () => setRefresh(n => n + 1);
		async function load() {
			try {
				const token = await getBrowserAccessToken();
				const result = await fetchInternalWebApi<{ data: ChatSample[] }>("/api/internal/fake-provider/simulate", token, {
					method: "POST", signal: abort.signal, body: JSON.stringify({ action: "activity" }),
				});
				if (!abort.signal.aborted) {
					setRows(result.data);
					setFailed(false);
				}
			} catch {
				if (!abort.signal.aborted) {
					setRows(null);
					setFailed(true);
				}
			}
		}
		void load();
		window.addEventListener("focus", update);
		return () => {
			abort.abort();
			window.removeEventListener("focus", update);
		};
	}, [refresh]);
	const models = [...new Set(rows?.map(row => row.model))];
	const active = models.includes(model) ? model : "";
	const filtered = (rows ?? []).filter(row => !active || row.model === active);
	const metrics = summarizeChatSamples(filtered);
	return <section className="min-w-0 space-y-3 rounded-xl border p-4 sm:p-5" aria-label={t("chatActivity")}>
		<div className="flex flex-wrap items-center gap-2">
			<h2 className="mr-auto font-semibold">{t("chatActivity")}</h2>
			{models.length > 1 && <Select value={active} onValueChange={setModel}>
				<SelectTrigger aria-label={hub("model")} className="order-last min-h-10 w-full max-w-full sm:order-none sm:min-h-0 sm:w-auto sm:max-w-xs">
					<SelectValue className="min-w-0"><span className="truncate">{active || t("allModels")}</span></SelectValue>
				</SelectTrigger>
				<SelectContent alignItemWithTrigger={false} className="max-w-[calc(100vw-2rem)] sm:w-max">
					<SelectItem value="">{t("allModels")}</SelectItem>
					{models.map(id => <SelectItem key={id} value={id}>
						<span className="whitespace-normal break-all">{id}</span>
					</SelectItem>)}
				</SelectContent>
			</Select>}
			<Button size="sm" variant="outline" onClick={() => setRefresh(n => n + 1)}>{t("refresh")}</Button>
		</div>
		<p className="text-xs text-muted-foreground">{t("privateHistory")}</p>
		{failed ? <p role="alert">{t("unavailable")}</p> : !rows ? <p role="status">{t("waiting")}</p> :
			!filtered.length ? <p className="text-sm">{t("noChat")}</p> : <>
				<div className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
					{[[t("requests"), filtered.length], [t("normal"), metrics.rate?.toLocaleString(locale, { style: "percent", maximumFractionDigits: 1 })],
						[t("firstMean"), metrics.first === null ? "—" : metrics.first + " ms"],
						[t("tokensPerSecond"), metrics.tps?.toFixed(1) ?? "—"]].map(([name, value]) =>
						<div key={name}><div className="text-xs text-muted-foreground">{name}</div><strong className="tabular-nums">{value}</strong></div>)}
				</div>
				<div className="max-h-64 overflow-auto">
					<Table className="max-sm:text-xs max-sm:[&_:is(th,td)]:px-1">
						<TableHeader><TableRow>
							<TableHead>{t("time")}</TableHead>
							<TableHead>{hub("model")}</TableHead>
							<TableHead className="hidden sm:table-cell">{t("operation")}</TableHead>
							<TableHead>{t("response")}</TableHead>
							<TableHead className="hidden sm:table-cell">{t("duration")}</TableHead>
						</TableRow></TableHeader>
						<TableBody>{filtered.map((row, i) => {
							const operation = t(("operations." + row.operation.replace(".", "_")) as never) + (row.stream ? " · " + t("stream") : "");
							return <TableRow key={row.started + "-" + i}>
								<TableCell className="tabular-nums">{new Date(row.started).toLocaleTimeString(locale)}
									<div className="text-xs text-muted-foreground sm:hidden">{row.durationMs} ms</div>
								</TableCell>
								<TableCell className="max-w-28 truncate sm:max-w-56" title={row.model}>{row.model}
									<div className="whitespace-normal text-xs text-muted-foreground sm:hidden">{operation}</div>
								</TableCell>
								<TableCell className="hidden sm:table-cell">{operation}</TableCell>
								<TableCell className={row.status >= 400 || row.cancelled ? "text-destructive" : ""}>{row.cancelled ? t("cancelled") : row.status}</TableCell>
								<TableCell className="hidden tabular-nums sm:table-cell">{row.durationMs} ms</TableCell>
							</TableRow>;
						})}</TableBody>
					</Table>
				</div>
			</>}
	</section>;
}
