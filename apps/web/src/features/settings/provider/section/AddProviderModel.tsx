import { useEffect, useState } from "react";
import { useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import ProviderCatalogCapabilities from "@/components/(gateway)/settings/account/ProviderCatalogCapabilities";
import type { ProviderManagedCatalogModel as Model } from "@/features/settings/account/providers/actions";
import { usdToNanos } from "@/lib/providerPricing";
import { useOptions } from "./Opportunities";
import { modelOffer, validateDraft } from "./providerDraft";

export function AddProviderModel({
	initial,
	slug,
	models,
	options,
	close,
	add,
}: {
	initial: string;
	slug: string;
	models: Model[];
	options: Record<string, string[]>;
	close: () => void;
	add: (model: Model) => void;
}) {
	const t = useTranslations("SettingsUI.providerDashboard.hub");
	const tier = useTranslations("SettingsUI.rateLimitPolicies.tier.tiers");
	const c = useTranslations("SettingsUI.providerCatalogCopy");
	const [id, setId] = useState(initial);
	const [upstream, setUpstream] = useState(initial.split("/").at(-1) ?? "");
	const [search, setSearch] = useState(initial);
	const [input, setInput] = useState("");
	const [output, setOutput] = useState("");
	const [review, setReview] = useState(false);
	const [capabilities, setCapabilities] = useState<Model["capabilities"]>([
		{ id: "text.generate", parameters: options["text.generate"]?.includes("stream") ? ["stream"] : [] },
	]);
	useEffect(() => {
		const timer = setTimeout(() => setSearch(id.trim()), 250);
		return () => clearTimeout(timer);
	}, [id]);
	const matches = useOptions(slug, search);
	const known = matches.data?.find((row) => row.id === id.trim());
	const priceIn = usdToNanos(input),
		priceOut = usdToNanos(output);
	const model = modelOffer(id.trim(), upstream.trim(), { input: 0, output: 0, cache: null });
	model.pricing[0].price_nanos = priceIn ?? 0;
	model.pricing[1].price_nanos = priceOut ?? 0;
	model.capabilities = capabilities;
	const issues = validateDraft(model, models, slug, !!known);
	if (priceIn == null || priceOut == null) issues.push("invalidPrice");
	const canonical = Object.fromEntries(
		Object.entries(options).filter(([key]) => !["chat.completions", "messages", "responses"].includes(key)),
	);
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{c(review ? "review" : "addModel")}</DialogTitle>
					<DialogDescription>{t("draftHint")}</DialogDescription>
				</DialogHeader>
				{review ? (
					<div className="space-y-3 break-all text-sm">
						<p>
							{c("canonicalId")} · {model.id} → {model.provider_model_slug}
						</p>
						<p>
							{t("rates")} · {input} / {output}
						</p>
						{capabilities.map((item) => (
							<p key={item.id}>
								{item.id} · {item.parameters.join(", ")}
							</p>
						))}
						{issues.map((key) => (
							<p role="alert" key={key} className="text-destructive">
								{t(key as never)}
							</p>
						))}
					</div>
				) : (
					<>
						<label className="space-y-2 text-sm">
							{c("canonicalId")}
							<Input value={id} maxLength={120} placeholder={slug + "/model"} onChange={(e) => setId(e.target.value)} />
						</label>
						{known ? (
							<p className="text-sm text-muted-foreground">{known.name}</p>
						) : (
							<div className="flex flex-wrap gap-2">
								{matches.isError && <p role="alert">{c("loadFailed")}</p>}
								{matches.data
									?.filter((row) => !models.some((m) => m.id === row.id))
									.slice(0, 5)
									.map((row) => (
										<Button
											key={row.id}
											variant="outline"
											size="sm"
											className="max-w-full"
											onClick={() => {
												setId(row.id);
												setUpstream(row.id.split("/").at(-1)!);
											}}
										>
											<span className="truncate">{row.id}</span>
										</Button>
									))}
							</div>
						)}
						<label className="space-y-2 text-sm">
							{c("providerModelID")}
							<Input value={upstream} onChange={(e) => setUpstream(e.target.value)} />
						</label>
						<p className="text-sm font-medium">{tier("standard")} · {t("rates")}</p>
						<div className="grid grid-cols-2 gap-3 text-sm">
							<label>
								{c("input")}
								<Input inputMode="decimal" maxLength={24} value={input} onChange={(e) => setInput(e.target.value)} />
							</label>
							<label>
								{c("output")}
								<Input inputMode="decimal" maxLength={24} value={output} onChange={(e) => setOutput(e.target.value)} />
							</label>
						</div>
						<details>
							<summary className="mb-2 cursor-pointer text-sm">
								{c("capabilities")} · {capabilities.map((x) => x.id).join(", ")}
							</summary>
							<ProviderCatalogCapabilities
								label={c("capabilities")}
								disabled={false}
								value={capabilities}
								options={canonical}
								onChange={setCapabilities}
							/>
						</details>
					</>
				)}
				<DialogFooter>
					<Button variant="outline" onClick={() => (review ? setReview(false) : close())}>
						{review ? c("editor") : t("cancel")}
					</Button>
					<Button disabled={review && !!issues.length} onClick={() => (review ? add(model) : setReview(true))}>
						{c(review ? "addModel" : "review")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
