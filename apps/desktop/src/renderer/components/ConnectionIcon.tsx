import { Plug } from "lucide-react";
import { resolveLogo } from "@phaseo/app-kit/logos";
import { connectionLogoCandidates } from "../../shared/phaseoConnections";
import { cn } from "../lib/utils";

// The web's brand assets, bundled so logos work offline and in packaged builds (as ModelLogo does).
const assets = import.meta.glob<string>("../../../../web/public/logos/*.svg", { eager: true, query: "?url", import: "default" });
const bundled = (path?: string) => path?.startsWith("/logos/") ? assets[`../../../../web/public${path}`] : undefined;

/** A connection's service icon, kept apart from its name: the service's logo when Phaseo has one, else a plug. */
export function ConnectionIcon({ serverUrl, className }: { serverUrl?: string | null; className?: string }) {
	for (const id of connectionLogoCandidates(serverUrl)) {
		const light = bundled(resolveLogo(id, { theme: "light", fallbackToColor: true }).src), dark = bundled(resolveLogo(id, { theme: "dark", fallbackToColor: true }).src);
		if (light && dark) return <span className={cn("harness-logo size-3.5 shrink-0", className)} aria-hidden="true"><img className="harness-logo-light" src={light} alt="" /><img className="harness-logo-dark" src={dark} alt="" /></span>;
	}
	return <Plug aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground", className)} />;
}
