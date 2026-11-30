import { settingsStringKey } from "@/i18n/settings-string-keys";

import { useState } from "react";
import { useSettingsRouter as useRouter } from "../PrivateSettingsQuery";
import { Copy, ExternalLink, RefreshCw, Terminal } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "@/i18n/react";
import { localizedSettingsError } from "@/i18n/error-messages";
import { reauthorizeCliScopesAction } from "@/features/settings/authorized-apps/actions";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useLocalizedOAuthScopes } from "@/components/(gateway)/oauth/useLocalizedOAuthScopes";
import { writeClipboardText } from "@/lib/clipboard";

interface ReauthorizeDialogProps {
	authorizationId: string;
	appName: string;
	homepageUrl?: string | null;
	currentScopes: string[];
	additionalScopes: string[];
}

export default function ReauthorizeDialog({ authorizationId, appName, homepageUrl, currentScopes, additionalScopes }: ReauthorizeDialogProps) {
	const t = useTranslations("SettingsUI");
	const s = (key: string) => t(settingsStringKey(key) as never);
	const { getScopeCopy } = useLocalizedOAuthScopes();
	const isPhaseoCli = appName === "Phaseo CLI";
	const [open, setOpen] = useState(false);
	const [selectedAdditionalScopes, setSelectedAdditionalScopes] = useState<string[]>([]);
	const [saving, setSaving] = useState(false);
	const router = useRouter();

	const copyCliCommand = async () => {
		if (!(await writeClipboardText("phaseo login"))) return;
		toast.success(s("Copied phaseo login"));
	};
	const toggleAdditionalScope = (scope: string, checked: boolean) => {
		setSelectedAdditionalScopes((current) => checked ? Array.from(new Set([...current, scope])) : current.filter((value) => value !== scope));
	};
	const reauthorizeOnWeb = async () => {
		setSaving(true);
		const result = await reauthorizeCliScopesAction({ data: { authorizationId, scopes: Array.from(new Set([...currentScopes, ...selectedAdditionalScopes])) } });
		setSaving(false);
		if (result.error) {
			toast.error(localizedSettingsError(result.error, t, "Action failed"));
			return;
		}
		toast.success(s("CLI permissions restored"));
		setOpen(false);
		setSelectedAdditionalScopes([]);
		router.refresh();
	};

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button variant="outline" size="sm" className="min-w-0 flex-1 rounded-md sm:flex-none">
					<RefreshCw className="size-4" /> {s("Reauthorize")}
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{s("Reauthorize app")} {appName}</DialogTitle>
					<DialogDescription>
						{isPhaseoCli ? s("phraseRestoreRemovedPermissionsOnTheWebOrStartAGenuinelyFreshSessionFromTheCLI") : s("phraseOAuthMustBeRestartedByTheApplicationSoItCanCreateAFreshSecurePKCERequest")}
					</DialogDescription>
				</DialogHeader>

				{isPhaseoCli ? (
					<div className="space-y-3">
						<div className="rounded-md border bg-muted/30 p-3">
								<div className="text-sm font-medium">{s("CLI permissions")}</div>
							{additionalScopes.length > 0 ? (
								<>
									<p className="mt-1 text-xs text-muted-foreground">{s("phraseSelectPermissionsYouPreviouslyRemovedRestoredAccessAppliesWhenTheCLINextRefreshesItsSession")}</p>
									<div className="mt-3 max-h-48 space-y-1 overflow-y-auto">
										{additionalScopes.map((scope) => (
											<label key={scope} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/60">
												<Checkbox checked={selectedAdditionalScopes.includes(scope)} onCheckedChange={(checked) => toggleAdditionalScope(scope, checked === true)} />
												<span className="text-xs">{getScopeCopy(scope).label}</span>
											</label>
										))}
									</div>
									<Button type="button" className="mt-3 w-full rounded-md" disabled={saving || selectedAdditionalScopes.length === 0} onClick={reauthorizeOnWeb}>
										<RefreshCw className="size-4" />
										{saving ? s("phraseRestoring") : s("Restore selected permissions")}
									</Button>
								</>
							) : (
								<Callout tone="success" className="mt-2">
									{s("phraseAllAvailableCLIPermissionsAreCurrentlyAuthorized")}
								</Callout>
							)}
						</div>
						<div className="flex items-center justify-between gap-3 rounded-md border bg-muted/40 p-3">
							<div className="flex min-w-0 items-center gap-2"><Terminal className="size-4 shrink-0 text-muted-foreground" /><code className="truncate text-sm">phaseo login</code></div>
							<Button type="button" size="sm" variant="outline" className="rounded-md" onClick={copyCliCommand}><Copy className="size-3.5" /> {s("Copy")}</Button>
						</div>
					</div>
				) : homepageUrl ? (
					<p className="text-sm text-muted-foreground">{s("phraseOpenTheApplicationAndSignInWithPhaseoAgainToReviewItsRequestedPermissions")}</p>
				) : (
					<p className="text-sm text-muted-foreground">{s("phraseOpenThisApplicationWhereYouOriginallyConnectedItThenChooseItsPhaseoSignInOrReconnectOption")}</p>
				)}

				{!isPhaseoCli && homepageUrl ? (
					<DialogFooter><Button asChild className="rounded-md"><a href={homepageUrl} target="_blank" rel="noopener noreferrer">{s("Open application")} <ExternalLink className="size-4" /></a></Button></DialogFooter>
				) : null}
			</DialogContent>
		</Dialog>
	);
}
