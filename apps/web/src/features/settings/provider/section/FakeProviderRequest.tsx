import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useLocale, useTranslations } from "@/i18n/react";
import { getBrowserAccessToken } from "@/lib/fetchers/internal/accountAuthClient";
import { fetchInternalWebApiResponse } from "@/lib/web-api/client";
import type { ExperimentReport, Tier } from "./providerSimulation";
import { readFakeCompletion, type Completion } from "./fakeCompletion";
import { fakeOperations, supportsFakeStream, runOperation, SimulationError, type FakeOperation } from "./fakeOperation";
import { FakeMediaPreview } from "./FakeMediaPreview";

const operations = Object.keys(fakeOperations) as FakeOperation[];
const isDocument = (op: FakeOperation) => ["parse", "ocr", "extractions"].includes(op);
const fixedSample = (op: FakeOperation) => ["audio.transcription", "audio.translations", "audio.speech",
	"images.generations", "images.edits", "video.generation", "music.generate"].includes(op);

type Result = {
	operation: FakeOperation;
	success?: boolean;
	chunks?: number;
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
	const operationId = useId();
	const responseId = useId();
	const [prompt, setPrompt] = useState(t("example"));
	const [scenario, setScenario] = useState(incident ? "outage" : "success");
	const [stream, setStream] = useState(true);
	const [busy, setBusy] = useState(false);
	const [text, setText] = useState("");
	const [results, setResults] = useState<Result[]>([]);
	const [operation, setOperation] = useState<FakeOperation>("chat.completions");
	const [fileId, setFileId] = useState("");
	const [media, setMedia] = useState<{ blob: Blob; url: string }>();
	useEffect(() => () => { if (media) URL.revokeObjectURL(media.url); }, [media]);
	const [percent, setPercent] = useState<number>();
	const kind = fakeOperations[operation];
	const chat = kind === "chat";
	const scenarios = ["success", "slow", ...(chat ? ["json", "tool"] : []), "limit", "outage",
		...(stream ? ["interrupt"] : []), ...(kind === "job" ? ["fail"] : [])];
	const name = (op: FakeOperation) => t(("operations." + op.replace(".", "_")) as never);
	const scenarioLabel = (key: string) => t((!chat && key === "success" ? "normal" : key) as never);
	const noPrompt = ["files.list", "audio.transcription", "audio.translations", "audio.realtime", "batch"].includes(operation);
	const hint = fixedSample(operation) ? "fixture" : operation.startsWith("files.") ? "fileNote"
		: isDocument(operation) ? "docHint" : operation === "audio.realtime" ? "replay"
		: operation === "moderations" ? "flagHint" : operation === "decisions" ? "denyHint"
		: operation === "rerank" ? "query" : operation === "batch" ? "jobNote" : null;
	function selectOperation(op: FakeOperation) {
		setOperation(op);
		setPrompt(op === "files.retrieve" ? fileId : op === "rerank" ? t("queryExample")
			: isDocument(op) || op === "files.upload" ? t("sampleText") : fixedSample(op) ? t("samplePrompt") : t("example"));
		setScenario(incident ? "outage" : "success");
		setStream(supportsFakeStream(op));
		setText("");
		setMedia(undefined);
		setPercent(undefined);
	}
	const request = useRef<AbortController | null>(null);
	useEffect(() => () => request.current?.abort(), []);

	async function send() {
		if (request.current || !prompt.trim()) return;
		const controller = new AbortController();
		request.current = controller;
		setBusy(true);
		setMedia(undefined);
		setPercent(undefined);
		setText("");
		// Each manual send is a new simulated session. Never write these
		// observations into a real deployment experiment.
		const challenger = chat && (experiment?.status === "promoted" ||
			(experiment?.status === "running" && Math.random() * 100 < (experiment.pct ?? 0)));
		const deployment = challenger ? experiment!.challenger : upstream;
		const result: Result = { operation, deployment, stream, status: t("failed"), duration: 0 };
		const started = performance.now();
		const elapsed = () => Math.round(performance.now() - started);
		try {
			const token = await getBrowserAccessToken();
			if (!chat) {
				const sample = await runOperation(token, { operation, deployment, model, stream, scenario, prompt },
					controller.signal, value => {
						if (stream) result.first ??= elapsed();
						setText(value);
					}, setPercent);
				controller.signal.throwIfAborted();
				setText(sample.media ? "" : sample.text ?? "");
				if (sample.media) setMedia({ blob: sample.media, url: URL.createObjectURL(sample.media) });
				if (sample.fileId) setFileId(sample.fileId);
				result.chunks = sample.chunks;
				result.status = "200 · OK";
				result.success = true;
				return;
			}
			const response = await fetchInternalWebApiResponse("/api/internal/fake-provider/chat/completions", token, {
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
			result.success = true;
			result.completion = completion;
			result.status = response.status + " · " + completion.finish;
			if (tier.rates) result.cost = (completion.input * tier.rates.input + completion.output * tier.rates.output) / 1e6;
		} catch (error) {
			if (controller.signal.aborted) result.status = t("cancelled");
			else if (error instanceof SimulationError) {
				const reason = error.message === "simulation_unavailable" ? t("unavailable") :
					error.message === "file_not_found" ? t("fileMissing") :
					error.message === "invalid_file_id" ? t("fileInvalid") :
					error.message === "missing_documents" ? t("documentMissing") :
					error.message === "failed" ? t("jobFailed") : error.message;
				result.status = error.status + " · " + reason;
			} else result.status = t("incomplete");
		} finally {
			result.duration = elapsed();
			setResults(previous => [result, ...previous.slice(0, 9)]);
			request.current = null;
			setBusy(false);
		}
	}

	const sendClass = supportsFakeStream(operation) ? "ms-auto" : "ms-auto w-full sm:w-auto";
	const money = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 9 });
	return (
		<section className="min-w-0 space-y-4 rounded-xl border p-4 sm:p-5" aria-label={t("title")}>
			<div>
				<h2 className="font-semibold">{t("title")}</h2>
				<p className="mt-1 text-sm text-muted-foreground">{t("hint")}</p>
			</div>
			<form className="space-y-3" onSubmit={event => { event.preventDefault(); void send(); }}>
				<div className="flex flex-col gap-1.5">
					<label className="text-sm font-medium" htmlFor={operationId}>{t("operation")}</label>
					<Select value={operation} disabled={busy} onValueChange={selectOperation}>
						<SelectTrigger id={operationId} className="min-h-10 w-full sm:min-h-0 sm:max-w-xs">
							<SelectValue>{name(operation)}</SelectValue>
						</SelectTrigger>
						<SelectContent alignItemWithTrigger={false}>
							{operations.map(op => <SelectItem key={op} value={op}>{name(op)}</SelectItem>)}
						</SelectContent>
					</Select>
				</div>
				{hint && <p className="text-xs text-muted-foreground">{t(hint)}</p>}
				{!noPrompt && <Textarea aria-label={t(operation === "files.retrieve" ? "fileId" : operation === "files.upload" ? "fileText" : "prompt")}
					placeholder={operation === "files.retrieve" ? t("fileId") : undefined}
					maxLength={4096} value={prompt} disabled={busy} onChange={e => setPrompt(e.target.value)} className="min-h-16" />}
				<div className="flex flex-wrap items-center gap-3 max-sm:[&>button]:min-h-10">
					<div className="flex w-full flex-col gap-1.5 sm:w-auto">
						<label className="text-sm font-medium sm:sr-only" htmlFor={responseId}>{t("response")}</label>
						<Select value={scenario} disabled={busy} onValueChange={setScenario}>
							<SelectTrigger id={responseId} className="w-full max-sm:min-h-10">
								<SelectValue>{scenarioLabel(scenario)}</SelectValue>
							</SelectTrigger>
							<SelectContent className="max-w-[calc(100vw-2rem)] sm:w-max">
								{scenarios.map(key => <SelectItem key={key} value={key}>{scenarioLabel(key)}</SelectItem>)}
							</SelectContent>
						</Select>
					</div>
					{supportsFakeStream(operation) && <label className="flex items-center gap-2 text-sm">
						<Switch checked={stream} disabled={busy || operation === "audio.realtime"} onCheckedChange={checked => {
							setStream(checked);
							if (!checked && scenario === "interrupt") setScenario("success");
						}} />
						{t("stream")}
					</label>}
					{busy
						? <Button className={sendClass} type="button" variant="outline" onClick={event => { event.preventDefault(); request.current?.abort(); }}>{t("cancel")}</Button>
						: <Button className={sendClass} type="submit" disabled={!prompt.trim()}>{t("send")}</Button>}
				</div>
			</form>
			{busy && percent != null && <div className="flex items-center gap-3 text-xs text-muted-foreground">
				<progress aria-label={t("job")} className="h-2 grow accent-primary" max={100} value={percent} />
				<span>{percent ? percent + "%" : t("waitJob")}</span>
			</div>}
			{media && <FakeMediaPreview media={media.blob} source={media.url} music={operation === "music.generate"} />}
			{((busy && percent == null) || text) && <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-sm">{text || t("waiting")}</pre>}
			{results.length > 0 && <div aria-live="polite">
				<h3 className="text-sm font-medium">{t("history")}</h3>
				<ol className="divide-y text-xs tabular-nums text-muted-foreground">
					{results.map((row, index) => <li key={index} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2">
						<span className="break-all font-medium text-foreground">{row.deployment}</span>
						<span>{name(row.operation)}</span>
						{supportsFakeStream(row.operation) && <span>{t(row.stream ? "stream" : "buffered")}</span>}
						{row.chunks != null && <span>{t("chunks", { count: row.chunks })}</span>}
						<span className={row.success ? "text-foreground" : "text-destructive"}>{row.status}</span>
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
