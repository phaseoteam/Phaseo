import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useLocale, useTranslations } from "@/i18n/react";
import { getBrowserAccessToken } from "@/lib/fetchers/internal/accountAuthClient";
import { fetchInternalWebApiResponse } from "@/lib/web-api/client";
import type { ExperimentReport, Tier } from "./providerSimulation";
import { readFakeCompletion, type Completion } from "./fakeCompletion";

const scenarios = ["success", "slow", "json", "tool", "limit", "outage", "interrupt"] as const;

type Result = {
	deployment: string;
	stream: boolean;
	status: string;
	duration: number;
	first?: number;
	completion?: Completion;
	cost?: number;
};

export function FakeProviderRequest({ model, tier, upstream, incident, experiment }: {
	model: string;
	tier: Tier;
	upstream: string;
	incident: boolean;
	experiment?: ExperimentReport;
}) {
	const t = useTranslations("SettingsUI.providerDashboard.hub.requestTest");
	const locale = useLocale();
	const [prompt, setPrompt] = useState(t("example"));
	const [scenario, setScenario] = useState(incident ? "outage" : "success");
	const [stream, setStream] = useState(true);
	const [busy, setBusy] = useState(false);
	const [text, setText] = useState("");
	const [results, setResults] = useState<Result[]>([]);
	const request = useRef<AbortController | null>(null);
	useEffect(() => () => request.current?.abort(), []);

	async function send() {
		if (request.current || !prompt.trim()) return;
		const controller = new AbortController();
		request.current = controller;
		setBusy(true);
		setText("");
		// Each manual send is a new simulated session. Never write these
		// observations into a real deployment experiment.
		const challenger = experiment?.status === "promoted" ||
			(experiment?.status === "running" && Math.random() * 100 < (experiment.pct ?? 0));
		const deployment = challenger ? experiment!.challenger : upstream;
		const result: Result = { deployment, stream, status: t("failed"), duration: 0 };
		const started = performance.now();
		const elapsed = () => Math.round(performance.now() - started);
		try {
			const response = await fetchInternalWebApiResponse("/api/internal/fake-provider/chat/completions", await getBrowserAccessToken(), {
				method: "POST",
				signal: controller.signal,
				body: JSON.stringify({
					model, deployment, stream, scenario,
					messages: [{ role: "user", content: prompt }],
					stream_options: stream ? { include_usage: true } : undefined,
				}),
			});
			if (!response.ok) {
				const payload = await response.json().catch(() => null);
				const reason = payload?.error === "simulation_unavailable" ? t("unavailable") : payload?.error?.message ?? t("failed");
				result.status = response.status + " · " + reason;
				return;
			}
			const completion = await readFakeCompletion(response, stream, (value) => {
				if (stream) result.first ??= elapsed();
				setText(value);
			});
			result.completion = completion;
			result.status = response.status + " · " + completion.finish;
			if (tier.rates) result.cost = (completion.input * tier.rates.input + completion.output * tier.rates.output) / 1e6;
		} catch {
			result.status = controller.signal.aborted ? t("cancelled") : t("incomplete");
		} finally {
			result.duration = elapsed();
			setResults(previous => [result, ...previous.slice(0, 9)]);
			request.current = null;
			setBusy(false);
		}
	}

	const money = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 9 });
	return (
		<section className="min-w-0 space-y-4 rounded-xl border p-4 sm:p-5" aria-label={t("title")}>
			<div>
				<h2 className="font-semibold">{t("title")}</h2>
				<p className="mt-1 text-sm text-muted-foreground">{t("hint")}</p>
			</div>
			<form className="space-y-3" onSubmit={event => { event.preventDefault(); void send(); }}>
				<Textarea aria-label={t("prompt")} maxLength={4096} value={prompt} disabled={busy}
					onChange={e => setPrompt(e.target.value)} className="min-h-16" />
				<div className="flex flex-wrap items-center gap-3">
					<select aria-label={t("response")} disabled={busy} value={scenario} onChange={e => setScenario(e.target.value)}
						className="h-9 rounded-md border bg-background px-3 text-sm">
						{scenarios.map(key => <option key={key} value={key} disabled={key === "interrupt" && !stream}>{t(key)}</option>)}
					</select>
					<label className="flex items-center gap-2 text-sm">
						<Switch checked={stream} disabled={busy} onCheckedChange={checked => {
							setStream(checked);
							if (!checked && scenario === "interrupt") setScenario("success");
						}} />
						{t("stream")}
					</label>
					{busy
						? <Button className="ms-auto" type="button" variant="outline" onClick={event => { event.preventDefault(); request.current?.abort(); }}>{t("cancel")}</Button>
						: <Button className="ms-auto" type="submit" disabled={!prompt.trim()}>{t("send")}</Button>}
				</div>
			</form>
			{(busy || text) && <pre className="whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-sm">{text || t("waiting")}</pre>}
			{results.length > 0 && <div aria-live="polite">
				<h3 className="text-sm font-medium">{t("history")}</h3>
				<ol className="divide-y text-xs tabular-nums text-muted-foreground">
					{results.map((row, index) => <li key={index} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2">
						<span className="break-all font-medium text-foreground">{row.deployment}</span>
						<span>{t(row.stream ? "stream" : "buffered")}</span>
						<span className={row.completion ? "text-foreground" : "text-destructive"}>{row.status}</span>
						{row.first != null && <span>{t("first", { ms: row.first })}</span>}
						<span>{t("timing", { ms: row.duration })}</span>
						{row.completion && <span>{t("counts", { input: row.completion.input, output: row.completion.output, chunks: row.completion.chunks })}</span>}
						{row.cost != null && <span>{t("cost", { cost: money.format(row.cost) })}</span>}
					</li>)}
				</ol>
			</div>}
		</section>
	);
}
