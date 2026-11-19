// src/routes/v1/generation/responses.ts
// Purpose: Data-plane route handler for responses requests.
// Why: Keeps endpoint wiring separate from pipeline logic.
// How: Wires HTTP routes to pipeline entrypoints and response helpers.

import { Hono } from "hono";
import type { Env } from "@/runtime/types";
import { makeEndpointHandler } from "@pipeline/index";
import { ResponsesSchema } from "@core/schemas";
import { withRuntime } from "../../utils";
import { cancelBackgroundResponseHandler, getBackgroundResponseHandler } from "./responses.background";

const responsesHandler = makeEndpointHandler({ endpoint: "responses", schema: ResponsesSchema });

export const responsesRoutes = new Hono<Env>();

responsesRoutes.post("/", withRuntime(responsesHandler));
// Background responses (background: true): retrieve and cancel by the gateway ID.
responsesRoutes.get("/:responseId", withRuntime(getBackgroundResponseHandler));
responsesRoutes.post("/:responseId/cancel", withRuntime(cancelBackgroundResponseHandler));
