import { Outlet, useParams } from "@tanstack/react-router";
import ShowFooterStyle from "@/components/layout/ShowFooterStyle";
import ScrollToTopOnModelChange from "./ScrollToTopOnModelChange";

// The overview route owns its robots metadata (indexable only when the model
// is live and substantive); legacy sub-paths redirect to it in `$.tsx`.
export default function ModelDetailLayout() {
	const { organisationId, modelId } = useParams({ from: "/{-$locale}/_dashboard/models/$organisationId/$modelId" });
	return (
		<>
			<ShowFooterStyle />
			<ScrollToTopOnModelChange routeKey={`${organisationId}/${modelId}`} />
			<Outlet />
		</>
	);
}
