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

/** Explicit access to a host route. Missing access denies agent navigation. */
export type AgentRouteAccess = 'public' | {
  readonly allOf?: readonly string[];
  readonly anyOf?: readonly string[];
};

/** A concrete destination resolved by the host's own router, before any effect. */
export interface AgentRouteEntry {
  readonly id: string;
  /** The host's concrete route path without query state. */
  readonly path: string;
  readonly access?: AgentRouteAccess;
  readonly allowedQueryParams?: AgentNavigationScreen['allowedQueryParams'];
}

export type AgentRouteLanding =
  | { readonly ok: true; readonly confirmation: 'confirmed'; readonly landedRouteId: string }
  | { readonly ok: true; readonly confirmation: 'unsupported' | 'unconfirmed' }
  | { readonly ok: false; readonly code: 'not-found' | 'forbidden' | 'redirected' };

export type AgentRouteExecutionOptions = { readonly signal?: AbortSignal };

export type AgentRouteRefusalReason = AgentRouteLandingFailure
  | 'unknown-route' | 'invalid-route' | 'not-permitted' | 'invalid-query'
  | 'unsaved-changes' | 'landing-unconfirmed' | 'navigation-limit';

type AgentRouteLandingFailure = Extract<AgentRouteLanding, { ok: false }>['code'];

/** The host owns route recognition, authorization, unsaved state, and the navigation effect. */
export interface AgentRouteTablePort {
  resolve(required: { readonly path: string }, options?: AgentRouteExecutionOptions): AgentRouteEntry | undefined;
  /** Resolve a confirmed landing reported as a declared alias back to its canonical route id. */
  canonicalize(required: { readonly routeId: string }, options?: AgentRouteExecutionOptions): string | undefined;
  authorize(required: { readonly entry: AgentRouteEntry }, options?: AgentRouteExecutionOptions): boolean | Promise<boolean>;
  /** A live read so the check and the caller's request to navigate happen in the same turn. */
  hasUnsavedChanges(required: Record<string, never>, options?: AgentRouteExecutionOptions): boolean;
  open(required: { readonly routeId: string; readonly path: string }, options?: AgentRouteExecutionOptions): AgentRouteLanding | Promise<AgentRouteLanding>;
  /** Bind to host diagnostics. These details are excluded from model-facing refusals. */
  logRefusal?(required: { readonly routeId: string; readonly reason: AgentRouteRefusalReason }): void;
}
