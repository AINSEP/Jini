/** Sites hooks consume the shared wire DTOs through this injected host port. */
export type AdminSiteListEntry = import("./admin-sites.js").AdminSiteListEntry;

export type AdminSiteBinding = import("./admin-sites.js").AdminSiteBinding;

export type AdminLocalSiteState = import("./admin-sites.js").AdminLocalSiteState;
export type AdminTrashedSite = import("./admin-sites.js").AdminTrashedSite;
export type AdminLocalSiteAction = import("./admin-sites.js").AdminLocalSiteAction;

export type AdminSitesSnapshot = import("./admin-sites.js").AdminSitesSnapshot;

export type AdminCreatedSite = import("./admin-sites.js").AdminCreatedSite;

export type AdminCreatedSiteAgentPluginTokens = import("./admin-sites.js").AdminCreatedSiteAgentPluginTokens;

export type AdminTokenSignInPlugin = import("./admin-sites.js").AdminTokenSignInPlugin;

export type AdminSiteActivation = import("./admin-sites.js").AdminSiteActivation;

/**
 * What the Sites screen hooks need from the outside world, as an interface rather than a direct
 * API import. One port for all three routes rather than one per operation: they read and write the
 * same `sites/` resource, and a test double for one is a double for the resource.
 *
 * `siteRowState`/`activationOutlook`/`siteNameErrorKey` (`rules.ts`) are deliberately NOT here —
 * they are pure rules with no I/O, and per the pattern a hook imports rules directly rather than
 * having them injected.
 */
export interface SitesPort {
  openSite?(required: { url: string }, optional?: Record<string, never>): void;
  manageLocalSite?(input: { name: string; action: AdminLocalSiteAction; confirmed?: boolean; checked?: boolean }, optional?: Record<string, never>): Promise<unknown>;
  listSites(): Promise<AdminSitesSnapshot>;
  createSite(input: { name: string; adminPassword?: string; agentPluginTokens?: Record<string, string> }, optional?: Record<string, never>): Promise<{ site: AdminCreatedSite; agentPluginTokens?: AdminCreatedSiteAgentPluginTokens }>;
  listTokenSignInPlugins(): Promise<{ plugins: AdminTokenSignInPlugin[] }>;
  activateSite(required: { name: string }, optional?: Record<string, never>): Promise<AdminSiteActivation>;
}
