// Purpose: GET /v1/images/models, the models usable on /v1/images/generations and /v1/images/edits.
// Why: The images API has no collection route of its own to hang the list on.
// How: Serves the shared per-endpoint list from the cached catalogue.

import { Hono } from "hono";
import type { Env } from "@/runtime/types";
import { withRuntime } from "../../utils";
import { lazyEndpointModels } from "./endpoint-models";

export const imagesModelsRoutes = new Hono<Env>();

imagesModelsRoutes.get("/", withRuntime(lazyEndpointModels("images")));
