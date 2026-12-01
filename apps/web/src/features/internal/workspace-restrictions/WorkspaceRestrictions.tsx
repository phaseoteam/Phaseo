import { useRef, useState, useTransition, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DisplayDate, DisplayDateTime } from "@/components/display/DisplayValue";
import { webQueryKeys } from "@/lib/query/queryKeys";
import { saveBlocklistDomain, searchWorkspaceRestrictions, setWorkspaceRestriction } from "./actions";
import type { BlocklistDomain, WorkspaceRestrictionRow } from "./types";

type Pending = { workspaceId: string; restricted: boolean } | null;

export function WorkspaceRestrictions({ workspaces, domains }: { workspaces: WorkspaceRestrictionRow[]; domains: BlocklistDomain[] }) {
	const t = useTranslations("SettingsUI");
	const queryClient = useQueryClient();
	const [busy, startTransition] = useTransition();
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<WorkspaceRestrictionRow[] | null>(null);
	const [pending, setPending] = useState<Pending>(null);
	const [reason, setReason] = useState("");
	const [newDomain, setNewDomain] = useState("");
	const [newNote, setNewNote] = useState("");
	const rows = results ?? workspaces;
	// Bumped by every search and by "Show restricted", so a slower, superseded search can't overwrite the view.
	const searchGeneration = useRef(0);

	const refresh = () => queryClient.invalidateQueries({ queryKey: [...webQueryKeys.account.all(), "internal", "workspace-restrictions"] });

	async function runSearch(term: string) {
		const generation = ++searchGeneration.current;
		const result = await searchWorkspaceRestrictions({ data: { query: term } });
		if (generation !== searchGeneration.current) return;
		if (result.ok === false) { toast.error(result.message ?? t("workspaceRestrictions.failed")); return; }
		setResults(term ? result.workspaces : null);
	}

	function search(event: FormEvent) {
		event.preventDefault();
		startTransition(() => runSearch(query.trim()));
	}

	function showRestricted() {
		searchGeneration.current += 1;
		setQuery("");
		setResults(null);
	}

	function confirm() {
		if (!pending || !reason.trim()) return;
		const change = pending;
		startTransition(async () => {
			const result = await setWorkspaceRestriction({ data: { workspaceId: change.workspaceId, restricted: change.restricted, reason: reason.trim() } });
			if (result.ok === false) { toast.error(result.message ?? t("workspaceRestrictions.failed")); return; }
			if (!result.changed) toast.message(t("workspaceRestrictions.unchanged"));
			else if (result.gatewayInvalidationFailed > 0) toast.warning(t("workspaceRestrictions.invalidationWarning"));
			else toast.success(change.restricted ? t("workspaceRestrictions.restricted") : t("workspaceRestrictions.unrestricted"));
			setPending(null);
			setReason("");
			await refresh();
			if (results) await runSearch(query.trim());
		});
	}

	function addDomain(event: FormEvent) {
		event.preventDefault();
		if (!newDomain.trim()) return;
		startTransition(async () => {
			const result = await saveBlocklistDomain({ data: { domain: newDomain, enabled: true, note: newNote.trim() || null } });
			if (result.ok === false) { toast.error(result.message ?? t("workspaceRestrictions.failed")); return; }
			toast.success(t("workspaceRestrictions.domainSaved", { domain: result.domain.domain }));
			setNewDomain("");
			setNewNote("");
			await refresh();
		});
	}

	function toggleDomain(domain: BlocklistDomain, enabled: boolean) {
		startTransition(async () => {
			const result = await saveBlocklistDomain({ data: { domain: domain.domain, enabled } });
			if (result.ok === false) { toast.error(result.message ?? t("workspaceRestrictions.failed")); return; }
			toast.success(t("workspaceRestrictions.domainSaved", { domain: domain.domain }));
			await refresh();
		});
	}

	return (
		<div className="space-y-10">
			<section className="space-y-4 rounded-md border p-5">
				<div className="space-y-1">
					<h2 className="text-base font-semibold">{results ? t("workspaceRestrictions.results") : t("workspaceRestrictions.restrictedList")}</h2>
				</div>
				<form onSubmit={search} className="flex flex-col gap-2 sm:flex-row">
					<label htmlFor="restriction-search" className="sr-only">{t("workspaceRestrictions.searchLabel")}</label>
					<Input
						id="restriction-search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t("workspaceRestrictions.searchPlaceholder")}
						className="h-10 rounded-md sm:flex-1"
					/>
					<Button type="submit" className="rounded-md" disabled={busy || !query.trim()}>{t("workspaceRestrictions.search")}</Button>
					{results ? <Button type="button" variant="outline" className="rounded-md" onClick={showRestricted}>{t("workspaceRestrictions.showRestricted")}</Button> : null}
				</form>
				{rows.length === 0 ? (
					<p className="text-sm text-muted-foreground">{t("workspaceRestrictions.none")}</p>
				) : (
					<div className="overflow-x-auto">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>{t("workspaceRestrictions.workspace")}</TableHead>
									<TableHead>{t("workspaceRestrictions.owner")}</TableHead>
									<TableHead>{t("workspaceRestrictions.status")}</TableHead>
									<TableHead>{t("workspaceRestrictions.reason")}</TableHead>
									<TableHead className="text-right"><span className="sr-only">{t("workspaceRestrictions.actions")}</span></TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{rows.map((row) => {
									const restricted = Boolean(row.restricted_at);
									const editing = pending?.workspaceId === row.workspace_id;
									return (
										<TableRow key={row.workspace_id} className="align-top">
											<TableCell>
												<div className="font-medium">{row.workspace_name ?? t("workspaceRestrictions.unnamed")}</div>
												<div className="font-mono text-xs text-muted-foreground">{row.workspace_id}</div>
											</TableCell>
											<TableCell className="text-sm">{row.owner_email ?? t("workspaceRestrictions.unknownOwner")}</TableCell>
											<TableCell className="text-sm">
												{restricted
													? <span>{t("workspaceRestrictions.restrictedSince")} <DisplayDateTime value={row.restricted_at} /></span>
													: <span className="text-muted-foreground">{t("workspaceRestrictions.notRestricted")}</span>}
											</TableCell>
											<TableCell className="max-w-xs text-sm">
												{row.last_reason ? (
													<div className="space-y-1">
														<p>{row.last_reason}</p>
														<p className="text-xs text-muted-foreground">
															{row.last_source === "automatic" ? t("workspaceRestrictions.automatic") : t("workspaceRestrictions.byStaff")}
														</p>
													</div>
												) : null}
											</TableCell>
											<TableCell className="text-right">
												{editing ? (
													<form
														className="flex min-w-64 flex-col gap-2"
														onSubmit={(event) => { event.preventDefault(); confirm(); }}
													>
														<label htmlFor={`reason-${row.workspace_id}`} className="text-left text-xs font-medium">{t("workspaceRestrictions.reasonLabel")}</label>
														<Input
															id={`reason-${row.workspace_id}`}
															value={reason}
															onChange={(event) => setReason(event.target.value)}
															placeholder={t("workspaceRestrictions.reasonPlaceholder")}
															maxLength={500}
															className="h-9 rounded-md"
														/>
														<div className="flex justify-end gap-2">
															<Button type="button" size="sm" variant="ghost" className="rounded-md" onClick={() => { setPending(null); setReason(""); }}>{t("workspaceRestrictions.cancel")}</Button>
															<Button type="submit" size="sm" variant={pending?.restricted ? "destructive" : "default"} className="rounded-md" disabled={busy || !reason.trim()}>
																{pending?.restricted ? t("workspaceRestrictions.restrict") : t("workspaceRestrictions.unrestrict")}
															</Button>
														</div>
													</form>
												) : (
													<Button
														size="sm"
														variant="outline"
														className="rounded-md"
														disabled={busy}
														onClick={() => { setPending({ workspaceId: row.workspace_id, restricted: !restricted }); setReason(""); }}
													>
														{restricted ? t("workspaceRestrictions.unrestrict") : t("workspaceRestrictions.restrict")}
													</Button>
												)}
											</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					</div>
				)}
			</section>

			<section className="space-y-4 rounded-md border p-5">
				<div className="space-y-1">
					<h2 className="text-base font-semibold">{t("workspaceRestrictions.blocklistTitle")}</h2>
					<p className="text-sm text-muted-foreground">{t("workspaceRestrictions.blocklistDescription")}</p>
				</div>
				<form onSubmit={addDomain} className="grid gap-2 sm:grid-cols-[1fr_1.5fr_auto]">
					<label htmlFor="blocklist-domain" className="sr-only">{t("workspaceRestrictions.domain")}</label>
					<Input id="blocklist-domain" value={newDomain} onChange={(event) => setNewDomain(event.target.value)} placeholder={t("workspaceRestrictions.domainPlaceholder")} className="h-10 rounded-md" />
					<label htmlFor="blocklist-note" className="sr-only">{t("workspaceRestrictions.note")}</label>
					<Input id="blocklist-note" value={newNote} onChange={(event) => setNewNote(event.target.value)} placeholder={t("workspaceRestrictions.notePlaceholder")} maxLength={500} className="h-10 rounded-md" />
					<Button type="submit" className="rounded-md" disabled={busy || !newDomain.trim()}>{t("workspaceRestrictions.addDomain")}</Button>
				</form>
				{domains.length === 0 ? (
					<p className="text-sm text-muted-foreground">{t("workspaceRestrictions.noDomains")}</p>
				) : (
					<div className="overflow-x-auto">
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>{t("workspaceRestrictions.domain")}</TableHead>
									<TableHead>{t("workspaceRestrictions.note")}</TableHead>
									<TableHead>{t("workspaceRestrictions.added")}</TableHead>
									<TableHead className="text-right">{t("workspaceRestrictions.blocking")}</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{domains.map((domain) => (
									<TableRow key={domain.domain}>
										<TableCell className="font-mono text-sm">{domain.domain}</TableCell>
										<TableCell className="text-sm text-muted-foreground">{domain.note}</TableCell>
										<TableCell className="text-sm"><DisplayDate value={domain.created_at} /></TableCell>
										<TableCell className="text-right">
											<Switch
												checked={domain.enabled}
												disabled={busy}
												onCheckedChange={(checked) => toggleDomain(domain, checked)}
												aria-label={t("workspaceRestrictions.toggleDomain", { domain: domain.domain })}
											/>
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</div>
				)}
			</section>
		</div>
	);
}
