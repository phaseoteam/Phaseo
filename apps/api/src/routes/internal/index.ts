// src/routes/internal/index.ts
// Purpose: Aggregate internal-only route groups.
// Why: Keep internal endpoints separated from public API surface.
// How: Mounts internal route modules under /internal/* namespaces.

import { Hono } from "hono";
import type { Env } from "@/runtime/types";
import { gatewayProbeRoutes } from "./gateway-probe";
import { fakeProviderRoutes } from "./fake-provider";
import { internalBatchWebhookRoutes } from "./batch-webhooks";
import { internalVideoWebhookRoutes } from "./video-webhooks";
import { internalCacheRoutes } from "./cache";
import { internalIoLogRoutes } from "./io-logs";
import { internalModelAccessRoutes } from "./model-access";
import { internalNotificationTestRoutes } from "./notification-tests";
import { internalObservabilityIncidentRoutes } from "./observability-incidents";
import { internalSpendBlockRoutes } from "./spend-blocks";

export const internalRouter = new Hono<Env>();

internalRouter.route("/gateway-probe", gatewayProbeRoutes);
internalRouter.route("/fake-provider", fakeProviderRoutes);
internalRouter.route("/batch-webhooks", internalBatchWebhookRoutes);
internalRouter.route("/cache", internalCacheRoutes);
internalRouter.route("/io-logs", internalIoLogRoutes);
internalRouter.route("/model-access", internalModelAccessRoutes);
internalRouter.route("/video-webhooks", internalVideoWebhookRoutes);
internalRouter.route("/notification-tests", internalNotificationTestRoutes);
internalRouter.route("/observability-incidents", internalObservabilityIncidentRoutes);
internalRouter.route("/spend-blocks", internalSpendBlockRoutes);
