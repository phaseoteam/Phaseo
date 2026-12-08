// Purpose: GET /v1/<api>/models handlers for the inference routers.
// Why: The catalogue modules are only evaluated when a list is asked for, not on every cold POST to the API itself.
// How: Imports the shared list handlers on first use.

import type { EndpointModelList } from "../control/models.by-endpoint";

const load = () => import("../control/models.by-endpoint");

export function lazyEndpointModels(list: EndpointModelList) {
	return async (req: Request) => (await load()).endpointModelsHandler(list)(req);
}

export function lazyEndpointModel(list: EndpointModelList) {
	return async (req: Request) => (await load()).endpointModelHandler(list)(req);
}
