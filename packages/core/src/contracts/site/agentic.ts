/**
 * @file Shared page-navigation metadata and host entity-lookup contracts.
 * Route validation and navigation execution stay in Agentic; hosts supply routes and lookups.
 */

/** Published navigation metadata. Hosts own routes and entity lookup; this module only projects
 * validated destinations. Entity navigation never executes a follow-up control. */
export interface AgentEntityTarget {
  readonly type: string;
  readonly routeTemplate: string;
}
export interface AgentNavigationScreen {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly path: string;
  readonly routeTemplates: readonly string[];
  readonly allowedQueryParams: Readonly<Record<string, readonly string[] | null>>;
  readonly entityTargets: readonly AgentEntityTarget[];
}
export interface ResolvedPageEntity {
  readonly params: Readonly<Record<string, string>>;
  /** Canonical selection identity when the published request ID was an alias. */
  readonly entityId?: string;
  readonly query?: Readonly<Record<string, string>>;
  /** Search the destination's published controls, then click the discovered handle separately. */
  readonly control?: { readonly query: string; readonly role: 'button'; readonly intent: string };
}
export type PageEntityLookup = (required: { page: string; type: string; id: string }, optional?: Record<string, never>) => Promise<ResolvedPageEntity | null>;
