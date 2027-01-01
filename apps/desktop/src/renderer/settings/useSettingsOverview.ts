import { useEffect, useState } from "react";
import { emptyOverview } from "../../shared/workspaceOverview";
import { useOptionalWorkspace } from "../app/workspace";

/** Agents and MCP can also be mounted outside the desktop workspace. */
export function useSettingsOverview(setError: (message: string) => void) {
	const workspace = useOptionalWorkspace();
	const api = workspace ? undefined : window.phaseoDesktop?.workspace;
	const [overview, setOverview] = useState(emptyOverview);
	useEffect(() => {
		if (!api) return;
		let pending = true;
		void api.overview().then(value => { if (pending) setOverview(value); }, reason => { if (pending) setError(String(reason)); });
		const unsubscribe = api.onOverviewChange(value => { pending = false; setOverview(value); });
		return () => { pending = false; unsubscribe(); };
	}, [api, setError]);
	return workspace ?? { overview, setOverview };
}
