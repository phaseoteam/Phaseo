import type { OAuthClients } from "./service";

declare const __PHASEO_OAUTH_CLIENTS__: OAuthClients | undefined;

/**
 * OAuth clients Phaseo registered itself, for services that don't let apps register (Google's Workspace MCP servers have
 * no dynamic client registration). Set at build time from PHASEO_GOOGLE_OAUTH_CLIENT_ID and PHASEO_GOOGLE_OAUTH_CLIENT_SECRET;
 * a desktop OAuth client's secret is not confidential (Google: "installed applications"). Without one, people enter their
 * own client under the server's "Your own OAuth client" in MCP settings.
 */
export const phaseoOAuthClients: OAuthClients = typeof __PHASEO_OAUTH_CLIENTS__ === "undefined" ? {} : __PHASEO_OAUTH_CLIENTS__;
