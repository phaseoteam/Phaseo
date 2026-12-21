import { useTranslations } from "@/i18n/react";
import { Braces } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { AudioPlayer } from "@/components/ui/media-player";
import { lazy, Suspense, useState } from "react";
import { buildChatRequestLogHref } from "@/components/(chat)/chatMessageMetadata";
import { formatUsdCost } from "@phaseo/app-kit/format";
import { extractEmbeddingVectors, extractGenerationUrls, formatCategoryLabel, normalizeModerationResult } from "@/lib/chat/roomRequestBuilders";
import { ocrText, rankedDocuments } from "@/lib/chat/documentTools";
import type { FormMode } from "./modelTryInputs";
import { record, type TryResult } from "./modelTryRun";

const Markdown = lazy(() => import("@/components/(chat)/openui/ChatAnswerContent").then(module => ({ default: module.ChatAnswerMarkdown })));
function Fallback() {
	const t = useTranslations("Catalogue.modelTry");
	return <p className="text-muted-foreground">{t("unavailable")} · {t("raw")}</p>;
}

function RawResponse({ value }: { value: unknown }) {
	const t = useTranslations("Catalogue.modelTry");
	const [open, setOpen] = useState(false);
	return <>
		<Button variant="outline" size="sm" className="h-7 gap-1 text-xs" onClick={() => setOpen(true)}><Braces className="size-3.5" />{t("raw")}</Button>
		{open && <Dialog open onOpenChange={setOpen}>
			<DialogContent closeLabel={t("close")} className="ph-mask min-w-0 sm:max-w-2xl">
				<DialogTitle>{t("raw")}</DialogTitle>
				<pre className="max-h-[65dvh] min-w-0 overflow-auto rounded-md bg-muted p-3 font-mono text-xs">{JSON.stringify(value, null, 2)}</pre>
			</DialogContent>
		</Dialog>}
	</>;
}

function ScoreBar({ score, signed = false }: { score: number; signed?: boolean }) {
	const width = Math.min(1, Math.abs(score)) * (signed ? 50 : 100);
	return <div aria-hidden className="relative h-1.5 overflow-hidden rounded-full bg-muted">
		{signed && <span className="absolute inset-y-0 left-1/2 w-px bg-muted-foreground" />}
		<span className="absolute inset-y-0 rounded-full bg-primary" style={{ width: width + "%", left: (signed ? 50 - (score < 0 ? width : 0) : 0) + "%" }} />
	</div>;
}

type Payload = Record<string, unknown>;

function Decision({ raw, request }: { raw: Payload; request: Payload }) {
	const t = useTranslations("Catalogue.modelTry");
	const answer = record(Array.isArray(raw.answers) ? raw.answers[0] : record(raw.answers).result);
	const criteria = record(record(record(request.questions).result).criteria);
	const probabilities = record(answer.probabilities);
	const choice = answer.choice ?? answer.answer;
	const ranking = Array.isArray(answer.ranking) ? answer.ranking : null;
	const keys = ranking ?? (typeof choice === "string" ? [choice, ...Object.keys(probabilities).filter(key => key !== choice)] : []);
	if (!keys.length) return <Fallback />;
	return <div className="space-y-2">
		<p className="text-xs text-muted-foreground">{ranking ? t("ranking") : t("selected")}</p>
		<ol className="divide-y">{keys.map((key, index) => {
			const score = probabilities[key];
			return <li key={index} className="flex flex-wrap items-baseline gap-2 py-2">
				{ranking && <span className="text-xs tabular-nums text-muted-foreground">{index + 1}.</span>}
				<span className={index === 0 ? "flex-1 font-semibold" : "flex-1 text-muted-foreground"}>{String(criteria[key] ?? key)}</span>
				{typeof score === "number" && <span className="text-xs tabular-nums">{(score * 100).toFixed(1)}%</span>}
				{typeof score === "number" && <div className="basis-full"><ScoreBar score={score} /></div>}
			</li>;
		})}</ol>
	</div>;
}

function Fields({ raw }: { raw: Payload }) {
	const t = useTranslations("Catalogue.modelTry");
	const entries = Object.entries(record(raw.answers ?? raw.fields));
	if (!entries.length) return <Fallback />;
	return <dl className="divide-y">{entries.map(([name, field]) => {
		const data = record(field);
		const value = Object.hasOwn(data, "value") ? data.value : field;
		return <div key={name} className="py-2">
			<dt className="text-xs text-muted-foreground">{name}</dt>
			<dd className="whitespace-pre-wrap">{value == null ? t("missing") : typeof value === "object" ? <Fallback /> : String(value)}</dd>
		</div>;
	})}</dl>;
}

function BatchItem({ body }: { body: Payload }) {
	const t = useTranslations("Catalogue.modelTry");
	if (Array.isArray(body.data) && body.data.length) {
		if (Array.isArray(record(body.data[0]).embedding)) return <Embeddings data={body.data} />;
		const images = extractGenerationUrls(body);
		if (images.length) {
			return <>{images.map((src, i) => <img key={i} alt={t("generatedImage")} className="w-full rounded-md" src={String(src)} />)}</>;
		}
	}
	if (Array.isArray(body.results) && typeof record(body.results[0]).flagged === "boolean") {
		return <p>{body.results.some(item => record(item).flagged) ? t("flagged") : t("safe")}</p>;
	}
	return <Fallback />;
}

function JobStatus({ value }: { value: string }) {
	const t = useTranslations("Catalogue.modelTry");
	return value === "completed" || value === "queued" || value === "running" || value === "pending" || value === "processing" ? t(value) : value;
}

function Batch({ raw }: { raw: Payload }) {
	const t = useTranslations("Catalogue.modelTry");
	const results = record(raw.results);
	const rows = typeof results.text === "string" ? results.text.trim().split(/\r?\n/).map(line => {
		try { return JSON.parse(line); } catch { return { text: line }; }
	}) : Array.isArray(results.data) ? results.data : raw.results ? [results] : [];
	if (!rows.length) return <p>{t("status")} · <JobStatus value={String(raw.status ?? t("unknown"))} /></p>;
	return <ol className="divide-y">{rows.map((row, i) => {
		const item = record(row);
		const body = record(record(item.response).body ?? item.response_body ?? item.body ?? item);
		const first = Array.isArray(body.choices) ? record(body.choices[0]) : {};
		const output = Array.isArray(body.output) ? body.output.flatMap(part => {
			const content = record(part).content;
			return Array.isArray(content) ? content.map(block => record(block).text).filter(Boolean) : [];
		}).join("\n") : "";
		const error = record(item.error ?? body.error ?? item.error_body).message;
		const text = [error, record(first.message).content, first.text, body.output_text, body.text, output]
			.find(value => typeof value === "string" && value.trim());
		return <li key={i} className="space-y-1 py-2">
			<p className="text-xs text-muted-foreground">{String(item.custom_id ?? `${t("request")} ${i + 1}`)}</p>
			{typeof text === "string" && text ? <p className={error ? "text-destructive" : "whitespace-pre-wrap"}>{text}</p> : <BatchItem body={body} />}
		</li>;
	})}</ol>;
}

function Embeddings({ data, input }: { data: unknown[]; input?: unknown }) {
	const t = useTranslations("Catalogue.modelTry");
	const vectors = extractEmbeddingVectors({ data });
	if (!vectors.length) return <Fallback />;
	const first = vectors[0];
	const length = (v: number[]) => Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
	const label = (i: number) => Array.isArray(input) && typeof input[i] === "string" ? input[i] : t("input") + " " + (i + 1);
	return <div className="space-y-3">
		<p className="text-xs text-muted-foreground">{first.length.toLocaleString("en-US")} {t("dimensions")}{vectors.length > 1 && " · " + t("cosine")}</p>
		<div className="rounded-md bg-muted px-3 py-2"><span className="block text-xs text-muted-foreground">{vectors.length > 1 ? t("reference") : t("input")}</span>{label(0)}</div>
		{vectors.slice(1).map((v, i) => {
		const denominator = length(first) * length(v);
		const similarity = denominator && first.length === v.length ? v.reduce((sum, x, j) => sum + first[j] * x, 0) / denominator : null;
		return <div key={i} className="space-y-1.5">
			<div className="flex justify-between gap-2"><span>{label(i + 1)}</span><span className="text-xs tabular-nums">{similarity?.toFixed(4) ?? t("unavailable")}</span></div>
			{similarity !== null && <ScoreBar signed score={similarity} />}
		</div>;
	})}
	{vectors.length > 1 && <div className="flex justify-between text-xs text-muted-foreground"><span>−1</span><span>0</span><span>+1</span></div>}
	</div>;
}

export function TryOutput({ mode, result, request }: { mode: FormMode; result: TryResult; request: Record<string, unknown> }) {
	const t = useTranslations("Catalogue.modelTry");
	const { raw, blob } = result;
	const media = result.media;
	const usage = record(raw.usage);
	const pricing = record(usage.pricing_breakdown);
	const cost = pricing.total_usd_str ?? (typeof pricing.total_nanos === "number" ? pricing.total_nanos / 1e9 : usage.cost_usd ?? raw.cost_usd ?? raw.total_cost_usd);
	const requestId = result.requestId ?? record(raw.meta).request_id ?? raw.request_id ?? raw.requestId ?? raw.generation_id;
	const text = ocrText(raw);
	const moderation = mode === "text.moderate" ? normalizeModerationResult(raw) : null;
	const ranked = mode === "text.rerank" ? rankedDocuments(raw, request.documents as string[]) : [];
	return <section aria-label={t("result")} className="space-y-3 border-t pt-3 [overflow-wrap:anywhere]">
		<div className="flex flex-wrap items-center gap-2"><strong className="mr-auto">{t("result")}</strong>{typeof cost === "number" || typeof cost === "string" ? <span>{formatUsdCost(String(cost))}</span> : null}{Object.keys(raw).length > 0 && <RawResponse value={raw} />}</div>
		{result.partial && <p role="alert">{t("status")} · <JobStatus value={String(raw.status ?? raw.lifecycle_status)} /></p>}
		{media.map((src, i) => <div key={i} className="space-y-1">
			{/* The generation endpoints return media without timed caption tracks. */}
			{mode === "video.generate" ? (
				// oxlint-disable-next-line jsx-a11y/media-has-caption
				<video aria-label={t("video")} className="w-full rounded-md" controls src={src} />
			) : mode.startsWith("image.") ? <img className="w-full rounded-md" alt={t("generatedImage")} src={src} /> : (
				<AudioPlayer label={mode === "audio.speech" ? t("speech") : t("music")} src={src} />
			)}
			{mode === "audio.speech" ? <details><summary>{t("text")}</summary>{String(request.input)}</details> : null}
			<a href={src} download target="_blank" rel="noopener noreferrer" className="text-xs underline">{t("download")}</a>
		</div>)}
		{moderation ? <div><p>{moderation.flagged ? t("flagged") : t("safe")}</p>
			{Object.entries(moderation.categoryScores).sort((a, b) => b[1] - a[1]).map(([category, score]) =>
				<div key={category} className="space-y-1.5 py-2 text-xs">
					<div className="flex justify-between gap-2"><span>{formatCategoryLabel(category)}</span><span className="tabular-nums">{(score * 100).toFixed(2)}%</span></div>
					<ScoreBar score={score} />
				</div>)}</div>
			: mode === "text.embed" && Array.isArray(raw.data) ? <Embeddings data={raw.data} input={request.input} />
			: ranked.length ? <ol className="list-decimal space-y-2 pl-5">{ranked.map(item => <li key={item.index}>{item.text} {item.score !== null ? <small>({item.score.toFixed(4)})</small> : null}</li>)}</ol>
			: mode === "decisions.make" ? <Decision raw={raw} request={request} />
			: mode === "extraction.extract" ? <Fields raw={raw} />
			: mode === "batch" ? <Batch raw={raw} />
			: text && (mode === "ocr" || mode === "parse") ? <Suspense fallback={<p className="whitespace-pre-wrap">{text}</p>}><Markdown content={text} /></Suspense>
			: text ? <p className="whitespace-pre-wrap">{text}</p>
			: !blob && !media.length ? <Fallback /> : null}
		{(requestId || result.job || blob || raw.provider || raw.status || raw.id) ? (
		<details><summary className="cursor-pointer text-xs text-muted-foreground">{t("details")}</summary>
			{typeof raw.provider === "string" && <p className="text-xs">{t("provider")} · {raw.provider}</p>}
			{typeof raw.status === "string" && <p className="text-xs">{t("status")} · <JobStatus value={raw.status} /></p>}
			{!result.job && typeof raw.id === "string" && <p className="select-all text-xs">{t("request")} · {raw.id}</p>}
			{typeof requestId === "string" ? <a className="text-xs underline" target="_blank" rel="noopener noreferrer" href={buildChatRequestLogHref(requestId)}>{t("log")}</a> : null}
			{result.job ? <p className="select-all text-xs">{t("job")} {result.job}</p> : null}
			{blob && <p className="text-xs">{blob.type} · {blob.size.toLocaleString()} {t("bytes")}</p>}
		</details>) : null}
	</section>;
}
