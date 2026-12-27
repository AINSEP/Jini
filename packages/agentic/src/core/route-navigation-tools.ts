import { ToolInputError } from '@jini-ai/core';
import { findCapabilityInputError, type CapabilityDef } from '@jini-ai/core/contracts/capabilities';
import type {
  AgentRouteEntry, AgentRouteExecutionOptions, AgentRouteLanding, AgentRouteRefusalReason, AgentRouteTablePort,
} from '@jini-ai/core/contracts/site/agentic';
import { normalizeAgentLabel } from './guards.js';

export const DEFAULT_RUN_NAVIGATION_LIMIT = Number.POSITIVE_INFINITY;

/** A command over the host's route table. Register only when the host provides that table. */
export const ROUTE_NAVIGATION_CAPABILITY = {
  id: 'navigation.route',
  inputExample: { route: '/pages' },
  usageNotes: 'Use a host route path, with only the query state declared for that route.',
  description:
    'Open a host route path such as /pages or /pages/42/edit. The host checks permissions and refuses if any mounted view has unsaved changes. Reports whether the landing was confirmed.\n' +
    'Use when: You know the exact host route path (and any declared query parameters) and want to navigate the active UI session there.\n' +
    'Don\'t use when: You want to open a published page by page ID or select a row — use navigation.open instead; to open a published entity route by { page, entity }, use page.navigate instead; to list available pages, use navigation.list.\n' +
    'Arguments: route is a required host route path starting with / (no //, #, backslash, whitespace, or . / .. segments), with optional query parameters allowed by that route\'s declaration.\n' +
    'Returns: { ok: true, routeId, confirmation: "confirmed" | "unsupported" } on success, or { ok: false, error: { code, reason } } on refusal.\n' +
    'Side effects: Navigates the active session view to the route on an accepted request and when the host limits navigations per run, spends one attempt from that allowance for each schema-valid call while attempts remain, even for a refused route. Changes no saved record.\n' +
    'Fails when: Returns { ok: false, error: { code, reason } } with code route_not_available (invalid path, unknown route, not permitted, disallowed query or landing error), unsaved_changes, landing_unconfirmed, or navigation_limit_reached; throws ToolInputError for an unknown capability ID ("That tool is not a route navigation capability."), non-object input ("Pass an object containing the route navigation arguments.") or schema errors; aborts propagate.\n' +
    'Keywords: open route, navigate path, go to url path, switch screen\n' +
    'Example requests: "Open the editor for this page.", "Take me to the pages screen."',
  inputSchema: {
    type: 'object',
    properties: { route: { type: 'string', description: 'Host route path starting with /, with optional declared query parameters.' } },
    required: ['route'],
    additionalProperties: false,
  },
  risk: 'write',
  surface: 'session',
  requiresConfirmation: false,
} as const satisfies CapabilityDef;

const REFUSALS = {
  route_not_available: 'That route is not available.',
  unsaved_changes: 'There are unsaved changes. Ask the user to save or discard them before navigating.',
  landing_unconfirmed: 'The route was requested but the landing was not confirmed. Do not assume it opened.',
  navigation_limit_reached: 'This run has reached its navigation limit. Continue without opening another route.',
} as const;

export type AgentRouteRefusalCode = keyof typeof REFUSALS;

export type AgentRouteOpenResult =
  | { readonly ok: true; readonly routeId: string; readonly confirmation: 'confirmed' | 'unsupported' }
  | { readonly ok: false; readonly error: { readonly code: AgentRouteRefusalCode; readonly reason: string } };

export interface RouteNavigationTools {
  readonly capabilities: readonly [typeof ROUTE_NAVIGATION_CAPABILITY];
  readonly capabilityIds: readonly string[];
  execute(required: { readonly capabilityId: string; readonly input: Record<string, unknown> }, options?: AgentRouteExecutionOptions): Promise<AgentRouteOpenResult>;
}

interface RouteRequest {
  readonly path: string;
  readonly query: URLSearchParams;
}

function isAmbiguousSegment({ segment }: { segment: string }): boolean {
  try {
    const decoded = decodeURIComponent(segment);
    return decoded === '.' || decoded === '..' || /[/\\\p{Cc}]/u.test(decoded);
  } catch {
    return true;
  }
}

/** Refuse path forms that browser URL normalization and a router could interpret differently. */
function routeRequest({ route }: { route: string }): RouteRequest | undefined {
  const queryStart = route.indexOf('?');
  const path = queryStart < 0 ? route : route.slice(0, queryStart);
  if (!path.startsWith('/') || path.startsWith('//') || route.includes('#') || /[\\\s]/.test(path)) return undefined;
  if (path.split('/').some(segment => isAmbiguousSegment({ segment }))) return undefined;
  return { path, query: new URLSearchParams(queryStart < 0 ? '' : route.slice(queryStart + 1)) };
}

function queryAllowed({ entry, query }: { entry: AgentRouteEntry; query: URLSearchParams }): boolean {
  const params: NonNullable<AgentRouteEntry['allowedQueryParams']> = entry.allowedQueryParams ?? {};
  for (const [key, value] of query) {
    if (!Object.hasOwn(params, key)) return false;
    const values = params[key];
    if (values !== null && !values?.includes(value)) return false;
  }
  return true;
}

async function entryPermitted(
  { ports, entry }: { ports: AgentRouteTablePort; entry: AgentRouteEntry },
  options: AgentRouteExecutionOptions = {},
): Promise<boolean> {
  if (entry.access === 'public') return true;
  if (entry.access === undefined) return false;
  return ports.authorize({ entry }, options);
}

function refuse(
  { ports, routeId, reason }: { ports: AgentRouteTablePort; routeId: string; reason: AgentRouteRefusalReason },
  { code = 'route_not_available' }: { code?: AgentRouteRefusalCode } = {},
): AgentRouteOpenResult {
  ports.logRefusal?.({ routeId, reason });
  return { ok: false, error: { code, reason: REFUSALS[code] } };
}

function landingResult(
  { ports, entry, landing }: { ports: AgentRouteTablePort; entry: AgentRouteEntry; landing: AgentRouteLanding },
  options: AgentRouteExecutionOptions = {},
): AgentRouteOpenResult {
  if (!landing.ok) return refuse({ ports, routeId: entry.id, reason: landing.code });
  if (landing.confirmation === 'unsupported') return { ok: true, routeId: entry.id, confirmation: 'unsupported' };
  if (landing.confirmation === 'confirmed' && matchesLanding({ ports, entry, landing }, options)) {
    return { ok: true, routeId: entry.id, confirmation: 'confirmed' };
  }
  return refuse({ ports, routeId: entry.id, reason: 'landing-unconfirmed' }, { code: 'landing_unconfirmed' });
}

function matchesLanding(
  { ports, entry, landing }: { ports: AgentRouteTablePort; entry: AgentRouteEntry; landing: Extract<AgentRouteLanding, { confirmation: 'confirmed' }> },
  options: AgentRouteExecutionOptions = {},
): boolean {
  return landing.landedRouteId === entry.id || ports.canonicalize({ routeId: landing.landedRouteId }, options) === entry.id;
}

async function openRoute(
  { ports, entry, query }: { ports: AgentRouteTablePort; entry: AgentRouteEntry; query: URLSearchParams },
  options: AgentRouteExecutionOptions = {},
): Promise<AgentRouteOpenResult> {
  options.signal?.throwIfAborted();
  if (ports.hasUnsavedChanges({}, options)) {
    return refuse({ ports, routeId: entry.id, reason: 'unsaved-changes' }, { code: 'unsaved_changes' });
  }
  const search = query.toString();
  const path = search ? `${entry.path}?${search}` : entry.path;
  const landing = await ports.open({ routeId: entry.id, path }, options);
  options.signal?.throwIfAborted();
  return landingResult({ ports, entry, landing }, options);
}

async function navigate(
  { ports, route }: { ports: AgentRouteTablePort; route: string },
  options: AgentRouteExecutionOptions = {},
): Promise<AgentRouteOpenResult> {
  const request = routeRequest({ route });
  if (!request) return refuse({ ports, routeId: route.split('?')[0]!, reason: 'invalid-route' });
  const entry = ports.resolve({ path: request.path }, options);
  if (!entry) return refuse({ ports, routeId: request.path, reason: 'unknown-route' });
  if (!await entryPermitted({ ports, entry }, options)) return refuse({ ports, routeId: entry.id, reason: 'not-permitted' });
  if (!queryAllowed({ entry, query: request.query })) return refuse({ ports, routeId: entry.id, reason: 'invalid-query' });
  return openRoute({ ports, entry, query: request.query }, options);
}

/** Bind once per authenticated run, reusing the tool for every invocation in that run. */
export function createRouteNavigationTools(
  { ports }: { readonly ports: AgentRouteTablePort },
  { maxNavigations = DEFAULT_RUN_NAVIGATION_LIMIT }: { readonly maxNavigations?: number } = {},
): RouteNavigationTools {
  if (maxNavigations !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(maxNavigations) || maxNavigations < 0)) {
    throw new RangeError('maxNavigations must be a non-negative safe integer or Infinity.');
  }
  let attempts = 0;
  return {
    capabilities: [ROUTE_NAVIGATION_CAPABILITY],
    capabilityIds: [ROUTE_NAVIGATION_CAPABILITY.id],
    async execute({ capabilityId, input }, options = {}) {
      options.signal?.throwIfAborted();
      const route = readNavigationInput({ capabilityId, input });
      if (attempts >= maxNavigations) {
        return refuse({ ports, routeId: route.split('?')[0]!, reason: 'navigation-limit' }, { code: 'navigation_limit_reached' });
      }
      // Reserve before the first await so concurrent calls spend from the same run allowance.
      attempts += 1;
      return navigate({ ports, route }, options);
    },
  };
}

function readNavigationInput({ capabilityId, input }: { capabilityId: string; input: Record<string, unknown> }): string {
  if (capabilityId !== ROUTE_NAVIGATION_CAPABILITY.id) throw new ToolInputError({ message: 'That tool is not a route navigation capability.' });
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ToolInputError({ message: 'Pass an object containing the route navigation arguments.' });
  }
  const issue = findCapabilityInputError({ capability: ROUTE_NAVIGATION_CAPABILITY, input });
  if (issue) throw new ToolInputError({ message: normalizeAgentLabel({ raw: issue }).text });
  return input.route as string;
}
