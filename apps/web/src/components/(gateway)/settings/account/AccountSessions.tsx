// The Sessions page: every browser signed in to this account, with this one first, and signing out
// of one or all the others. CLI, desktop and app sign-ins are counted and managed under Connected Apps.
import { useEffect, useMemo, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { useFormatter, useLocale, useNow, useTranslations } from "@/i18n/react";
import { Link } from "@/i18n/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import {
	listAccountSessions,
	signOutAccountSession,
	signOutOtherAccountSessions,
	type AccountSession,
	type AccountSessions as Sessions,
} from "@/features/settings/account/sessions/actions";
import { recordDeviceSeen } from "@/features/step-up/actions";
import { browserDeviceId, browserTimeZone } from "@/lib/client/riskSignals";

/** "Active now" within 5 minutes; the recorder updates every 10 while a page is open. */
const ACTIVE_NOW_MS = 5 * 60 * 1000;

export default function AccountSessions({ initial }: { initial?: Sessions }) {
	const t = useTranslations("SettingsUI");
	const text = (key: string, values?: Record<string, unknown>) => t(`sessions.${key}` as never, values as never);
	const [data, setData] = useState<Sessions | null>(initial ?? null);
	const [failed, setFailed] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	// How many other devices the open confirmation is about; null when it is closed. Kept while it
	// closes, so the text doesn't change as the list empties.
	const [confirmCount, setConfirmCount] = useState<number | null>(null);
	const [confirmOpen, setConfirmOpen] = useState(false);

	useEffect(() => {
		if (initial) return;
		let cancelled = false;
		let loaded = false;
		listAccountSessions()
			.then(async (value) => {
				if (cancelled) return;
				setData(value);
				loaded = true;
				// Just signed in: this browser may not be recorded yet. Record it now and reload once,
				// so this device shows its browser and place.
				const current = value.sessions.find((session) => session.current);
				const deviceId = browserDeviceId();
				if (!current || current.browser || current.country || !deviceId) return;
				await recordDeviceSeen({ data: { deviceId, timeZone: browserTimeZone() } });
				const refreshed = await listAccountSessions();
				// Take only this device's row from the reload: anything signed out meanwhile stays gone.
				const updated = refreshed.sessions.find((session) => session.current);
				if (!cancelled && updated) {
					setData((latest) => latest ? { ...latest, sessions: latest.sessions.map((session) => (session.current ? updated : session)) } : latest);
				}
			})
			// A failed refresh keeps the list already shown.
			.catch(() => { if (!cancelled && !loaded) setFailed(true); });
		return () => { cancelled = true; };
	}, [initial]);

	const others = data?.sessions.filter((session) => !session.current) ?? [];

	const signOutOne = async (session: AccountSession) => {
		if (busy) return;
		setBusy(session.id);
		try {
			await signOutAccountSession({ data: { sessionId: session.id } });
			setData((current) => current ? { ...current, sessions: current.sessions.filter((entry) => entry.id !== session.id) } : current);
			toast.success(text("signedOut"));
		} catch {
			toast.error(text("failed"));
		} finally {
			setBusy(null);
		}
	};

	const signOutAll = async () => {
		if (busy) return;
		setBusy("all");
		try {
			const result = await signOutOtherAccountSessions();
			setData((current) => current ? { ...current, sessions: current.sessions.filter((entry) => entry.current) } : current);
			toast.success(text("signedOutOthers", { count: result.signedOut }));
		} catch {
			toast.error(text("failed"));
		} finally {
			setBusy(null);
			setConfirmOpen(false);
		}
	};

	return (
		<section aria-labelledby="sessions-title" className="space-y-3">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0 space-y-1">
					<h2 id="sessions-title" className="font-heading text-base font-medium">{text("title")}</h2>
					<p className="text-sm text-muted-foreground">{text("description")}</p>
				</div>
				<Button variant="outline" size="sm" disabled={!others.length || busy !== null} onClick={() => { setConfirmCount(others.length); setConfirmOpen(true); }}>
					{text("signOutOthers")}
				</Button>
			</div>

			{failed ? (
				<Alert variant="destructive" className="rounded-md">
					<AlertDescription>{text("loadFailed")}</AlertDescription>
				</Alert>
			) : !data ? (
				<div className="space-y-2">
					<Skeleton className="h-[76px] w-full rounded-md" />
					<Skeleton className="h-[76px] w-full rounded-md" />
				</div>
			) : (
				<div className="divide-y divide-border/60 rounded-md border border-border/60">
					{data.sessions.map((session) => (
						<SessionRow
							key={session.id}
							session={session}
							busy={busy === session.id}
							disabled={busy !== null}
							onSignOut={() => signOutOne(session)}
						/>
					))}
					{!others.length ? <p className="p-4 text-sm text-muted-foreground">{text("onlyThisDevice")}</p> : null}
				</div>
			)}

			<p className="text-xs text-muted-foreground">{text("note")}</p>

			{data ? (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/60 p-4">
					<div className="min-w-0">
						<p className="text-sm font-medium">{text("appsTitle")}</p>
						<p className="mt-0.5 text-sm text-muted-foreground">{text("appsDescription", { count: data.connectedApps })}</p>
					</div>
					<Button asChild variant="outline" size="sm">
						<Link href="/settings/authorized-apps">{text("manageApps")}</Link>
					</Button>
				</div>
			) : null}

			<AlertDialog open={confirmOpen} onOpenChange={(open) => { if (busy !== "all") setConfirmOpen(open); }}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{text("signOutOthersConfirmTitle")}</AlertDialogTitle>
						<AlertDialogDescription>{text("signOutOthersConfirmBody", { count: confirmCount ?? others.length })}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={busy === "all"}>{text("cancel")}</AlertDialogCancel>
						<AlertDialogAction
							disabled={busy === "all"}
							onClick={(event) => {
								event.preventDefault();
								void signOutAll();
							}}
						>
							{text("signOutOthers")}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</section>
	);
}

/** A country name, or null for codes that are not regions, such as Cloudflare's T1 (Tor). */
function regionName(names: Intl.DisplayNames | null, code: string | null): string | null {
	if (!code || !/^[A-Z]{2}$/.test(code)) return null;
	try {
		return names?.of(code) ?? code;
	} catch {
		return null;
	}
}

function SessionRow({ session, busy, disabled, onSignOut }: { session: AccountSession; busy: boolean; disabled: boolean; onSignOut: () => void }) {
	const t = useTranslations("SettingsUI");
	const text = (key: string, values?: Record<string, unknown>) => t(`sessions.${key}` as never, values as never);
	const locale = useLocale();
	const format = useFormatter();
	const display = useDisplayFormatters();
	const now = useNow({ updateInterval: 60_000 });
	const regionNames = useMemo(() => {
		try {
			return new Intl.DisplayNames([locale], { type: "region" });
		} catch {
			return null;
		}
	}, [locale]);

	const mobile = session.os === "iOS" || session.os === "Android";
	const Icon = mobile ? Smartphone : Monitor;
	const device = session.browser && session.os
		? text("browserOnOs", { browser: session.browser, os: session.os })
		: session.browser ?? session.os ?? text("unknownDevice");
	const country = regionName(regionNames, session.country);
	const place = session.city && country ? text("cityCountry", { city: session.city, country }) : country ?? text("unknownLocation");
	const lastActive = session.lastActiveAt ? new Date(session.lastActiveAt) : null;
	const activeNow = session.current || (lastActive !== null && now.getTime() - lastActive.getTime() < ACTIVE_NOW_MS);

	return (
		<div className="flex items-start justify-between gap-4 p-4">
			<div className="flex min-w-0 gap-3">
				<Icon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
				<div className="min-w-0">
					<p className="text-sm font-medium">
						{device}
						{session.current ? <span className="ml-2 text-xs font-normal text-emerald-700 dark:text-emerald-400">{text("thisDevice")}</span> : null}
					</p>
					<p className="mt-0.5 text-sm text-muted-foreground">{place}</p>
					<p className="mt-0.5 text-xs text-muted-foreground">
						{activeNow ? text("activeNow") : lastActive ? text("lastActive", { time: format.relativeTime(lastActive, now) }) : null}
						{" "}
						{text("signedIn", { date: display.date(session.createdAt) })}
						{session.twoFactor ? ` ${text("twoFactor")}` : ""}
					</p>
				</div>
			</div>
			{session.current ? null : (
				<Button variant="ghost" size="sm" disabled={disabled} onClick={onSignOut}>
					{busy ? text("signingOut") : text("signOut")}
				</Button>
			)}
		</div>
	);
}
