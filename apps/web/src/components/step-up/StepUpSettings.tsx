// Security settings for "Confirm it's you": the actions this person wants a code before, and the
// workspace owner's policy that turns them on for every member. Credit purchases always ask when
// one looks unusual; "Every purchase" asks every time. Turning a protection off asks for a code.
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useTranslations } from "@/i18n/react";
import Link from "@/components/link";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
	getStepUpSettings,
	saveStepUpSettings,
	saveWorkspaceStepUpPolicy,
	type StepUpSettings as Settings,
} from "@/features/step-up/actions";
import { runWithStepUp } from "@/lib/client/stepUpPrompt";
import { STEP_UP_ACTIONS, StepUpCancelledError, type StepUpAction } from "@/lib/stepUp/stepUpActions";

const TOGGLED_ACTIONS = STEP_UP_ACTIONS.filter((action): action is Exclude<StepUpAction, "purchases"> => action !== "purchases");

function withAction(actions: StepUpAction[], action: StepUpAction, on: boolean): StepUpAction[] {
	const next = actions.filter((value) => value !== action);
	return on ? [...next, action] : next;
}

export default function StepUpSettings() {
	const t = useTranslations("SettingsUI");
	const text = (key: string) => t(`stepUp.settings.${key}` as never);
	const [settings, setSettings] = useState<Settings | null>(null);
	const [failed, setFailed] = useState(false);
	const [saving, setSaving] = useState<"personal" | "workspace" | null>(null);

	useEffect(() => {
		let cancelled = false;
		getStepUpSettings()
			.then((value) => { if (!cancelled) setSettings(value); })
			.catch(() => { if (!cancelled) setFailed(true); });
		return () => { cancelled = true; };
	}, []);

	if (failed) {
		return (
			<Alert variant="destructive" className="rounded-md">
				<AlertDescription>{text("loadFailed")}</AlertDescription>
			</Alert>
		);
	}

	const save = async (scope: "personal" | "workspace", actions: StepUpAction[]) => {
		if (!settings || saving) return;
		setSaving(scope);
		try {
			if (scope === "personal") {
				const result = await runWithStepUp(() => saveStepUpSettings({ data: { actions } }));
				setSettings({ ...settings, personal: result.personal });
			} else {
				const result = await runWithStepUp(() => saveWorkspaceStepUpPolicy({ data: { actions } }));
				setSettings({ ...settings, workspace: result.workspace });
			}
			toast.success(text("saved"));
		} catch (error) {
			// Closing "Confirm it's you" leaves the setting as it was, without an error.
			if (!(error instanceof StepUpCancelledError) && (error as { name?: unknown } | null)?.name !== "StepUpCancelledError") {
				toast.error(text("saveFailed"));
			}
		} finally {
			setSaving(null);
		}
	};

	const methodNote = settings
		? settings.hasTotp
			? text("methodTotp")
			: t.rich("stepUp.settings.methodEmail" as never, { mfa: (chunks: ReactNode) => <Link href="/settings/account/mfa" className="underline underline-offset-2">{chunks}</Link> } as never)
		: null;

	return (
		<section aria-labelledby="step-up-title" className="space-y-3">
			<div className="space-y-1">
				<h2 id="step-up-title" className="font-heading text-base font-medium">{text("title")}</h2>
				<p className="text-sm text-muted-foreground">{text("description")}</p>
				{methodNote ? <p className="text-sm text-muted-foreground">{methodNote}</p> : null}
			</div>

			{!settings ? (
				<div className="space-y-3 py-2">
					<Skeleton className="h-16 w-full rounded-md" />
					<Skeleton className="h-16 w-full rounded-md" />
				</div>
			) : (
				<>
					<ActionList
						idPrefix="personal"
						title={text("personalTitle")}
						selected={settings.personal}
						required={settings.workspace}
						disabled={saving !== null}
						onChange={(actions) => save("personal", actions)}
					/>
					<p className="text-xs text-muted-foreground">{text("autoTopUpNote")}</p>

					{settings.workspaceId ? (
						<div className="space-y-2 border-t border-border/60 pt-5">
							<h3 className="text-sm font-medium">{text("workspaceTitle")}</h3>
							<p className="text-sm text-muted-foreground">{text("workspaceDescription")}</p>
							{!settings.isOwner ? (
								<p className="text-xs text-muted-foreground">{text("workspaceOwnerOnly")}</p>
							) : null}
							<ActionList
								idPrefix="workspace"
								selected={settings.workspace}
								required={[]}
								disabled={!settings.isOwner || saving !== null}
								onChange={(actions) => save("workspace", actions)}
							/>
						</div>
					) : null}
				</>
			)}
		</section>
	);
}

function ActionList({
	idPrefix,
	title,
	selected,
	required,
	disabled,
	onChange,
}: {
	idPrefix: string;
	title?: string;
	selected: StepUpAction[];
	/** Set by the workspace's policy: shown on and locked. */
	required: StepUpAction[];
	disabled: boolean;
	onChange: (actions: StepUpAction[]) => void;
}) {
	const t = useTranslations("SettingsUI");
	const text = (key: string) => t(`stepUp.settings.${key}` as never);
	const purchasesRequired = required.includes("purchases");
	const everyPurchase = purchasesRequired || selected.includes("purchases");

	return (
		<div className="space-y-2">
			{title ? <h3 className="text-sm font-medium">{title}</h3> : null}
			<div className="divide-y divide-border/60 rounded-md border border-border/60">
				<div className="space-y-3 p-4">
					<div className="min-w-0">
						<p className="text-sm font-medium">{text("purchasesLabel")}</p>
						<p className="mt-0.5 text-sm text-muted-foreground">{text("purchasesUnusualHint")}</p>
					</div>
					<RadioGroup
						value={everyPurchase ? "every" : "unusual"}
						onValueChange={(value) => onChange(withAction(selected, "purchases", value === "every"))}
						disabled={disabled || purchasesRequired}
						className="gap-2"
					>
						<div className="flex items-center gap-2">
							<RadioGroupItem value="unusual" id={`${idPrefix}-purchases-unusual`} />
							<Label htmlFor={`${idPrefix}-purchases-unusual`} className="text-sm font-normal">{text("purchasesUnusual")}</Label>
						</div>
						<div className="flex items-center gap-2">
							<RadioGroupItem value="every" id={`${idPrefix}-purchases-every`} />
							<Label htmlFor={`${idPrefix}-purchases-every`} className="text-sm font-normal">{text("purchasesEvery")}</Label>
						</div>
					</RadioGroup>
					{purchasesRequired ? <p className="text-xs text-muted-foreground">{text("requiredByWorkspace")}</p> : null}
				</div>
				{TOGGLED_ACTIONS.map((action) => {
					const locked = required.includes(action);
					const id = `${idPrefix}-step-up-${action}`;
					return (
						<div key={action} className="flex items-start justify-between gap-4 p-4">
							<div className="min-w-0">
								<Label htmlFor={id} className="text-sm font-medium">{text(`actions.${action}.label`)}</Label>
								<p className="mt-0.5 text-sm text-muted-foreground">{text(`actions.${action}.description`)}</p>
								{locked ? <p className="mt-1 text-xs text-muted-foreground">{text("requiredByWorkspace")}</p> : null}
							</div>
							<Switch
								id={id}
								checked={locked || selected.includes(action)}
								disabled={disabled || locked}
								onCheckedChange={(checked) => onChange(withAction(selected, action, checked === true))}
							/>
						</div>
					);
				})}
			</div>
		</div>
	);
}
