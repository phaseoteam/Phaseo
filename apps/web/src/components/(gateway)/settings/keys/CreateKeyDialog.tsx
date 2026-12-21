import { useInvalidatePrivateSettings } from "../PrivateSettingsQuery";
import React, { useState } from "react";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { createApiKeyAction } from "@/features/settings/keys/actions";
import {
	DropdownMenu,
	DropdownMenuTrigger,
	DropdownMenuContent,
	DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "@/i18n/react";
import { localizedSettingsError } from "@/i18n/error-messages";
import {
	API_KEY_LIMIT_PRESETS,
	getApiKeyPreset,
	type ApiKeyPresetId,
} from "@/lib/gateway/secretReveal";
import { SecretRevealActions } from "./SecretRevealActions";
import { KeyStorageLocationPicker } from "./KeyStorageLocationPicker";
import { captureProductEvent, takeModelTryAttribution } from "@/lib/productAnalytics";
import { runWithStepUp } from "@/lib/client/stepUpPrompt";

export default function CreateKeyDialog({
	currentUserId,
	currentTeamId,
	currentWorkspaceId,
	teams,
	workspaces,
}: {
	currentUserId?: string | null;
	currentTeamId?: string | null;
	currentWorkspaceId?: string | null;
	teams?: Array<{ id: string | null; name: string }>;
	workspaces?: Array<{ id: string | null; name: string }>;
}) {
	const resolvedTeams = workspaces ?? teams;
	const resolvedCurrentTeamId = currentWorkspaceId ?? currentTeamId ?? null;
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [loading, setLoading] = useState(false);
	const t = useTranslations("SettingsUI");
	const invalidateSettings = useInvalidatePrivateSettings();
	const [plainKey, setPlainKey] = useState<string | null>(null);
	const [storageLocations, setStorageLocations] = useState<string[]>([]);
	const [selectedPresetId, setSelectedPresetId] =
		useState<ApiKeyPresetId>("production");
	const [selectedTeamId, setSelectedTeamId] = useState<string | null>(
		resolvedCurrentTeamId
	);

	const missingContext = !currentUserId;
	const canCreate =
		!!name && !loading && !missingContext && selectedTeamId !== undefined;

	async function onCreate(e?: React.FormEvent) {
		e?.preventDefault();
		if (!name) return;
		if (!currentUserId || selectedTeamId === undefined) {
			setPlainKey(null);
			setLoading(false);
			toast.error(t("strings.phraseSignInAndSelectAWorkspaceBeforeCreatingAnAPIKey" as never));
			return;
		}
		try {
			setLoading(true);
			// call server action and get plaintext key
			const teamArg =
				selectedTeamId === null ? "" : (selectedTeamId as string);
			const res: any = await runWithStepUp(() => createApiKeyAction(
				{ data: { name, creatorUserId: currentUserId as string, workspaceId: teamArg, scopes: JSON.stringify([]), limits: getApiKeyPreset(selectedPresetId).limits, storageLocations } }
			));
			setPlainKey(res?.plaintext ?? null);
			void invalidateSettings();
			captureProductEvent("api_key_created", {
				...takeModelTryAttribution(),
				preset: selectedPresetId,
				surface: "settings",
			});
		} catch (err: unknown) {
			toast.error(localizedSettingsError(err, t, "Action failed"));
		} finally {
			setLoading(false);
		}
	}

	function onClose() {
		setOpen(false);
		setName("");
		setPlainKey(null);
		setSelectedPresetId("production");
		setStorageLocations([]);
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(val: boolean) => {
				if (!val) {
					// user dismissed the dialog (backdrop click / Escape)
					onClose();
				} else {
					setOpen(true);
				}
			}}
		>
			<DialogTrigger asChild>
				<Button
					variant="default"
					size="sm"
					className="flex items-center"
				>
					<Plus className="h-4 w-4" />
					{t("strings.Create Key" as never)}
				</Button>
			</DialogTrigger>

			<DialogContent className="gap-5 sm:max-w-lg">
				<DialogHeader className="gap-2">
					<DialogTitle>{t("keys.createKey")}</DialogTitle>
					<DialogDescription>
						{t("strings.phraseCreateANewAPIKeyForAWorkspace" as never)}
					</DialogDescription>
					<Callout tone="warning">
						{t("strings.phraseTheKeyWillBeShownOnlyOnceCopyItAndStoreItSomewhereSafe" as never)}
					</Callout>
				</DialogHeader>

				{!plainKey ? (
					<form onSubmit={onCreate} className="space-y-5">
						{/* Team selector (dropdown placed above name input) */}
						{resolvedTeams && resolvedTeams.length > 0 ? (
							<DropdownMenu>
								<DropdownMenuTrigger render={<Button
										variant="outline"
										size="sm"
										className="w-full flex items-center justify-between" />}>

										<span>
											{resolvedTeams.find(
												(t) => t.id === selectedTeamId
											)?.name || t("strings.Personal" as never)}
										</span>
										<ChevronDown className="ml-2 h-4 w-4" />

								</DropdownMenuTrigger>
								<DropdownMenuContent
									side="bottom"
									align="start"
									className="w-full rounded-lg"
								>
									{resolvedTeams.map((t) => (
										<DropdownMenuItem
											key={String(t.id ?? "__null")}
											onClick={() =>
												setSelectedTeamId(t.id ?? null)
											}
											className="rounded-lg"
										>
											{t.name}
										</DropdownMenuItem>
									))}
								</DropdownMenuContent>
							</DropdownMenu>
						) : null}
						<Input
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder={t("keys.keyName")}
						/>
						<div className="space-y-2">
							<div className="text-sm font-medium">{t("strings.Preset" as never)}</div>
							<div className="grid gap-2 sm:grid-cols-2">
								{API_KEY_LIMIT_PRESETS.map((preset) => {
									const selected = selectedPresetId === preset.id;
									return (
										<button
											key={preset.id}
											type="button"
											onClick={() => setSelectedPresetId(preset.id)}
											className={[
												"rounded-md border p-3 text-left transition",
												selected
													? "border-foreground bg-muted/60"
													: "border-border hover:border-foreground/40",
											].join(" ")}
										>
											<div className="text-sm font-medium">
												{t(`keys.presets.${preset.id}.title` as never)}
											</div>
											<div className="mt-1 text-xs leading-5 text-muted-foreground">
												{t(`keys.presets.${preset.id}.description` as never)}
											</div>
										</button>
									);
								})}
							</div>
						</div>
						<div className="space-y-2">
							<div>
								<label htmlFor="create-key-storage" className="text-sm font-medium">
									{t("keyStorage.title")}{" "}
									<span className="font-normal text-muted-foreground">{t("keyStorage.optional")}</span>
								</label>
								<p className="mt-1 text-xs leading-5 text-muted-foreground">{t("keyStorage.help")}</p>
							</div>
							<KeyStorageLocationPicker id="create-key-storage" value={storageLocations} onChange={setStorageLocations} disabled={loading} />
						</div>
						<DialogFooter>
							<DialogClose asChild>
								<Button
									type="button"
									variant="ghost"
									onClick={onClose}
								>
									{t("strings.Cancel" as never)}
								</Button>
							</DialogClose>
						<Button type="submit" disabled={!canCreate}>
							{loading ? t("keys.creatingKey") : t("keys.createKey")}
							</Button>
						</DialogFooter>
					</form>
				) : (
					<div className="space-y-5">
						<div className="ph-no-capture select-all break-all rounded-lg border border-border bg-muted/60 p-3 font-mono text-xs leading-5 sm:text-sm">
							{plainKey}
						</div>
						<p className="text-sm leading-5 text-muted-foreground">
							{t("strings.phraseThisKeyWillNotBeShownAgainAndGivesAnyoneAccessToYourCreditsForYourWorkspaceKeepThisCodeSecretAtAllTimes" as never)}
						</p>
						<SecretRevealActions
							secret={plainKey}
							name={name || "Phaseo API key"}
							kind="api-key"
						/>
						<DialogFooter className="pt-1">
							<DialogClose asChild>
								<Button onClick={onClose}>{t("labels.done")}</Button>
							</DialogClose>
						</DialogFooter>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
