// Spike protection on the Key Security page: what happens when an API key suddenly spends far more
// than usual (public.sweep_key_spikes), and the alerts and pauses from the last 30 days.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useFormatter, useTranslations } from "@/i18n/react";
import { Link } from "@/i18n/navigation";
import { keyDetailHref } from "@/components/(gateway)/settings/keys/keyDetailHref";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import {
	getKeySpikeProtectionAction,
	setKeySpikeProtectionAction,
	type KeySpikeMode,
	type KeySpikeProtection as Protection,
} from "@/features/settings/security/actions";

const MODES: KeySpikeMode[] = ["pause", "alert", "off"];

function usd(nanos: number): string {
	return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(nanos / 1e9);
}

export default function KeySpikeProtection({ workspaceId, initial }: { workspaceId: string; initial?: Protection }) {
	const t = useTranslations("SettingsUI");
	const text = (key: string, values?: Record<string, unknown>) => t(`keySpikeProtection.${key}` as never, values as never);
	const format = useFormatter();
	const [data, setData] = useState<Protection | null>(initial ?? null);
	const [failed, setFailed] = useState(false);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (initial) return;
		let cancelled = false;
		getKeySpikeProtectionAction({ data: { workspaceId } })
			.then((result) => {
				if (cancelled) return;
				if (result.ok) setData(result.data);
				else setFailed(true);
			})
			.catch(() => { if (!cancelled) setFailed(true); });
		return () => { cancelled = true; };
	}, [initial, workspaceId]);

	const save = async (mode: KeySpikeMode) => {
		if (!data || saving || mode === data.mode) return;
		const previous = data.mode;
		setData({ ...data, mode });
		setSaving(true);
		try {
			const result = await setKeySpikeProtectionAction({ data: { workspaceId, mode } });
			if (!result.ok) throw new Error("save failed");
			toast.success(text("saved"));
		} catch {
			setData((current) => (current ? { ...current, mode: previous } : current));
			toast.error(text("saveFailed"));
		} finally {
			setSaving(false);
		}
	};

	return (
		<section aria-labelledby="key-spike-title" className="space-y-3">
			<div className="space-y-1">
				<h2 id="key-spike-title" className="font-heading text-base font-medium">{text("title")}</h2>
				<p className="text-sm text-muted-foreground">{text("description")}</p>
			</div>

			{failed ? (
				<Alert variant="destructive" className="rounded-md">
					<AlertDescription>{text("loadFailed")}</AlertDescription>
				</Alert>
			) : !data ? (
				<Skeleton className="h-40 w-full rounded-md" />
			) : (
				<>
					<RadioGroup
						value={data.mode}
						onValueChange={(value) => save(value as KeySpikeMode)}
						disabled={!data.canManage || saving}
						className="divide-y divide-border/60 rounded-md border border-border/60 gap-0"
					>
						{MODES.map((mode) => (
							<div key={mode} className="flex items-start gap-3 p-4">
								<RadioGroupItem value={mode} id={`key-spike-${mode}`} className="mt-0.5" />
								<div className="min-w-0">
									<Label htmlFor={`key-spike-${mode}`} className="text-sm font-medium">{text(`modes.${mode}.label`)}</Label>
									<p className="mt-0.5 text-sm text-muted-foreground">{text(`modes.${mode}.description`)}</p>
								</div>
							</div>
						))}
					</RadioGroup>
					{!data.canManage ? <p className="text-xs text-muted-foreground">{text("managersOnly")}</p> : null}

					<div className="space-y-2 pt-2">
						<h3 className="text-sm font-medium">{text("recentTitle")}</h3>
						{data.events.length === 0 ? (
							<p className="text-sm text-muted-foreground">{text("recentEmpty")}</p>
						) : (
							<div className="divide-y divide-border/60 rounded-md border border-border/60">
								{data.events.map((event) => (
									<div key={event.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
										<div className="min-w-0">
											<p className="text-sm font-medium">
												{event.key_name}
												{event.key_prefix ? <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{event.key_prefix}…</span> : null}
											</p>
											<p className="mt-0.5 text-sm text-muted-foreground">
												{text(event.action === "paused" ? "eventPaused" : "eventAlert", { recent: usd(event.recent_nanos), usual: usd(event.baseline_nanos) })}
											</p>
											<p className="mt-0.5 text-xs text-muted-foreground">{format.dateTime(new Date(event.fired_at), { dateStyle: "medium", timeStyle: "short" })}</p>
										</div>
										{event.action === "paused" && event.key_status === "paused" && event.key_name && event.key_prefix ? (
											<Link href={keyDetailHref({ name: event.key_name, prefix: event.key_prefix, workspace_id: workspaceId })} className="text-sm font-medium underline underline-offset-2">{text("review")}</Link>
										) : null}
									</div>
								))}
							</div>
						)}
					</div>
				</>
			)}
		</section>
	);
}
