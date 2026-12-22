import { localizeHref } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { writeClipboardText } from "@/lib/clipboard";
import { sdkCode } from "@/lib/chat/sdkExport";
import { acceptsAudioUrl, buildInput, fields, type FormMode } from "./modelTryInputs";
import { modes, type Mode } from "./modelTryModes";
import { runTry, TryRequestError, type TryResult } from "./modelTryRun";
import { captureProductEvent, rememberModelTryAttribution } from "@/lib/productAnalytics";
import { TryOutput } from "./ModelTryOutput";

type RequestBody = Record<string, unknown>;

function Upload({ kind, onChange, fileOnly, setFile }: { kind: "image" | "audio"; onChange: (value: string) => void; fileOnly: boolean; setFile: (file?: File) => void }) {
	const t = useTranslations("Catalogue.modelTry");
	const [name, setName] = React.useState("");
	const [error, setError] = React.useState("");
	const reader = React.useRef<FileReader | null>(null);
	React.useEffect(() => () => reader.current?.abort(), []);
	return <>
		<Input id={"try-" + kind} type="file" accept={kind + "/*"} aria-label={t(kind)} onChange={event => {
			setFile(undefined);
			const file = event.target.files?.[0];
			reader.current?.abort();
			setError(""); setName(""); onChange("");
			if (!file) return;
			if (!file.type.startsWith(kind + "/") || file.size > 10 * 1024 * 1024) {
				setError(t("fileError")); return;
			}
			setName(file.name);
			if (kind === "audio") { setFile(file); return; }
			const next = new FileReader();
			reader.current = next;
			next.onload = () => onChange(String(next.result));
			next.onerror = () => setError(t("readError"));
			next.readAsDataURL(file);
		}} />
		{error ? <span role="alert" className="text-destructive">{error}</span> : null}
		{!fileOnly && !name ? <Input type="url" aria-label={t(kind === "image" ? "image" : "audioUrl")} placeholder={t("url")} onChange={event => onChange(event.target.value)} /> : null}
	</>;
}

export default function ModelTryForm({ mode, model, batchMode }: { mode: FormMode; model: string; batchMode?: Mode }) {
	const t = useTranslations("Catalogue.modelTry");
	const [values, setValues] = React.useState<Record<string, string>>({});
	const locale = useLocale();
	const [request, setRequest] = React.useState<RequestBody>();
	const [file, setFile] = React.useState<File>();
	const [result, setResult] = React.useState<TryResult>();
	const [error, setError] = React.useState("");
	const [status, setStatus] = React.useState("");
	const [job, setJob] = React.useState("");
	const [lookup, setLookup] = React.useState("");
	const [errorStatus, setErrorStatus] = React.useState(0);
	const [copy, setCopy] = React.useState("");
	const active = React.useRef<AbortController | null>(null);
	React.useEffect(() => () => active.current?.abort(), []);
	React.useEffect(() => () => {
		if (result?.blob && result.media[0]) URL.revokeObjectURL(result.media[0]);
	}, [result]);
	const busy = Boolean(status);
	const [, , path] = modes[mode];
	const code = React.useMemo(() => {
		if (!request || !copy) return "";
		if (request.file instanceof File) {
			const quotedModel = String(request.model).replaceAll("'", "'\\''");
			return `curl https://api.phaseo.app/v1/${path} -H "Authorization: Bearer $PHASEO_API_KEY" --form-string 'model=${quotedModel}' -F 'file=@./audio.mp3'`;
		}
		const sample = sdkCode({ endpoint: "/" + path, body: request }, "curl");
		return mode === "audio.speech" ? sample.replace("curl --request", "curl --output speech." + request.format + " --request") : sample;
	}, [request, path, mode, copy]);
	function prepare() {
		setErrorStatus(0);
		setError("");
		try {
			const body = buildInput(mode, model, values, file, batchMode, t);
			setRequest(body); setCopy("");
			return body;
		} catch (cause) { setError(String(cause instanceof Error ? cause.message : cause)); }
	}
	async function run(body?: RequestBody, resume?: string) {
		if (!body || active.current) return;
		const controller = new AbortController();
		active.current = controller;
		setError(""); setErrorStatus(0); setResult(undefined); setJob(resume ?? ""); setStatus(t("processing"));
		try {
			const output = await runTry(mode, body, controller.signal, (message, id) => {
				setJob(id); setStatus(message);
			}, resume, t);
			if (!controller.signal.aborted) {
				if (output.blob) output.media = [URL.createObjectURL(output.blob)];
				setResult(output); setJob("");
				if (!resume && !output.partial) captureProductEvent("model_try_succeeded", { model_id: model });
			}
		} catch (cause) {
			if (cause instanceof TryRequestError) {
				setErrorStatus(cause.status);
				if (mode === "batch" && cause.batchId) setJob(cause.batchId);
			}
			if (!controller.signal.aborted) setError(cause instanceof TryRequestError ? cause.message : t("failed"));
		} finally {
			active.current = null;
			setStatus("");
		}
	}
	return <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-3 text-sm [overflow-wrap:anywhere]">
		<form onSubmit={event => { event.preventDefault(); if (mode === "batch" && job) void run(request, job); else void run(prepare()); }}>
			<fieldset disabled={busy} className="min-w-0 space-y-3">
				{fields[mode].map(field => {
					const change = (value: string) => {
						setValues(current => ({ ...current, [field.name]: value }));
						setRequest(undefined); setResult(undefined); setError(""); setJob("");
					};
					return <div key={field.name} className="grid min-w-0 gap-1.5">
						<label htmlFor={"try-" + field.name} className="font-medium">{t(field.label)}{field.optional ? <span className="font-normal text-muted-foreground"> ({t("optional")})</span> : null}</label>
						{field.choices ? <select id={"try-" + field.name} className="h-9 w-full rounded-md border bg-background px-2" onChange={event => change(event.target.value)}>
							{field.choices.map(choice => <option key={choice} value={choice}>{choice === "choose" || choice === "rank" || choice === "optimize" ? t(choice) : choice}</option>)}
						</select> : field.kind === "image" || field.kind === "audio" ? <Upload kind={field.kind} onChange={change} setFile={setFile} fileOnly={mode === "audio.translations" || (mode === "audio.transcription" && !acceptsAudioUrl(model))} />
							: field.kind === "lines" ? <Textarea id={"try-" + field.name} rows={3} placeholder={field.hintKey ? t(field.hintKey) : field.hint} onChange={event => change(event.target.value)} />
							: <Input id={"try-" + field.name} type={field.kind === "number" ? "number" : "text"} min={1} placeholder={field.hintKey ? t(field.hintKey) : field.hint} onChange={event => change(event.target.value)} />}
					</div>;
				})}
				{mode === "batch" ? <p className="text-xs text-muted-foreground">{t("batchHint")}</p> : null}
				<div className="flex flex-wrap gap-2">
					<Button size="sm" type="submit">{mode === "batch" && job ? t("check") : result ? t("runAgain") : job ? t("newJob") : error ? t("retry") : t("run")}</Button>
					<Button size="sm" type="button" variant="outline" onClick={() => { if (prepare()) setCopy(t("copyCurl")); }}>{t("code")}</Button>
					{job && mode !== "batch" ? <Button size="sm" type="button" variant="outline" onClick={() => void run(request, job)}>{t("check")}</Button> : null}
				</div>
			</fieldset>
		</form>
		{busy ? <div className="flex items-center justify-between gap-2"><span role="status">{status}…</span><Button size="sm" variant="outline" onClick={() => active.current?.abort()}>{t("stop")}</Button></div> : null}
		{job ? <p className="select-all text-xs text-muted-foreground">{t("job")} {job}</p> : null}
		{error ? <div role="alert"><p className="text-destructive">{error}</p>
			{errorStatus === 401 ? <a className="underline" href={localizeHref(`/sign-in?returnUrl=${encodeURIComponent(window.location.pathname + window.location.search)}`, locale)}>{t("login")}</a>
				: errorStatus === 402 ? <a className="underline" href={localizeHref("/settings/credits", locale)}>{t("credits")}</a> : null}
		</div> : null}
		{["video.generate", "music.generate", "batch"].includes(mode) ? <details>
			<summary className="cursor-pointer text-xs text-muted-foreground">{t("existing")}</summary>
			<form className="mt-2 flex gap-2" onSubmit={event => {
				event.preventDefault();
				setRequest({ model }); setCopy("");
				void run({ model }, lookup.trim());
			}}>
				<Input aria-label={t("jobId")} placeholder={t("jobId")} required pattern="[a-zA-Z0-9_][a-zA-Z0-9_.\-]*" value={lookup} onChange={event => setLookup(event.target.value)} />
				<Button type="submit" disabled={busy || !lookup.trim()} size="sm">{t("check")}</Button>
			</form>
		</details> : null}
		{copy && code ? <div className="space-y-2">
			<pre className="max-h-56 overflow-auto rounded-md bg-muted p-2 text-xs">{code}</pre>
			<Button size="sm" variant="outline" onClick={async () => {
				const ok = await writeClipboardText(code);
				setCopy(ok ? t("copied") : t("retryCopy"));
				if (ok) captureProductEvent("quickstart_code_copied", { model_id: model, language: "curl", endpoint: path, code_kind: "request" });
			}}>{copy}</Button>
			<Button size="sm" variant="ghost" onClick={() => setCopy("")}>{t("hide")}</Button>
			<a className="block text-xs underline" href={localizeHref("/settings/keys", locale)} onClick={() => {
				captureProductEvent("quickstart_api_key_clicked", { model_id: model });
				rememberModelTryAttribution(model);
			}}>{t("apiKey")}</a>
		</div> : null}
		<span className="sr-only" role="status" aria-live="polite">{result ? t("completed") : ""}</span>
		{result && request ? <TryOutput mode={mode} result={result} request={request} /> : null}
	</div>;
}
