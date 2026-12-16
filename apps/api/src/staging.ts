import { DurableObject } from "cloudflare:workers";

export { default } from "./index";
export * from "./index";

// Staging v4 created this namespace. Keep its data intact without binding it
// to the gateway now that customer rate limits own admission.
export class FreeModelQuotaDurableObject extends DurableObject {}
