import { ToolInputError } from '@jini-ai/core';
import type { AcknowledgePageSelection, PageNavigationInput, PageNavigationResult } from '@jini-ai/core/contracts/site/agentic-dom';

import type { AgentNavigationScreen, PageEntityLookup } from '@jini-ai/core/contracts/site/agentic';

/** Reject unknown keys/values instead of letting route state choose an arbitrary destination.
 * @complexity O(q) in the small host-declared query, with O(q) output. */
function validatedQuery(
  { screen, query }: { screen: AgentNavigationScreen; query: Readonly<Record<string, string>> },
  { keepScreenQuery = true }: { keepScreenQuery?: boolean } = {},
): string {
  const result = new URLSearchParams(keepScreenQuery ? screen.path.split('?')[1] : '');
  for (const [key, value] of Object.entries(query)) {
    if (!Object.hasOwn(screen.allowedQueryParams, key)) throw new ToolInputError({ message: `Query parameter "${key}" is not allowed on ${screen.id}` });
    const allowed = screen.allowedQueryParams[key];
    if (typeof value !== 'string' || (allowed && !allowed.includes(value))) throw new ToolInputError({ message: `Invalid value for "${key}"` });
    result.set(key, value);
  }
  const text = result.toString();
  return text ? `?${text}` : '';
}

/** Encode each resolved identifier as one segment; traversal and ambiguous dot segments fail closed. */
function expandRoute({ template, params }: { template: string; params: Readonly<Record<string, string>> }, _options = {}): string {
  if (!template.startsWith('/') || template.startsWith('//') || /[?#\\]/.test(template)) throw new ToolInputError({ message: 'Invalid published route template' });
  return template.replace(/:([A-Za-z][A-Za-z0-9]*)/g, (_match, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    if (!value || value === '.' || value === '..') throw new ToolInputError({ message: `Missing or invalid route parameter "${name}"` });
    return encodeURIComponent(value);
  });
}

/** Resolve only entities explicitly published by this screen, through the host's lookup port.
 * @throws Unknown entities, missing records, invalid queries and unpublished destinations.
 * @complexity O(t + q + s), t declared targets, q query entries, s route/identifier length. */
export async function resolvePageNavigation(
  { screen, input }: { screen: AgentNavigationScreen; input: PageNavigationInput },
  { lookupEntity, acknowledgeSelection }: { lookupEntity?: PageEntityLookup; acknowledgeSelection?: AcknowledgePageSelection } = {},
): Promise<PageNavigationResult> {
  if (!input.entity) return { path: `${screen.path.split('?')[0]}${validatedQuery({ screen, query: input.query ?? {} })}` };
  const target = requireNavigationTarget({ screen, type: input.entity.type });
  const entityId = typeof input.entity.id === 'string' ? input.entity.id.trim() : '';
  if (!entityId) throw new ToolInputError({ message: `A ${input.entity.type} id is required to open it on ${screen.id}. List the screen's items to get valid ids.` });
  if (!lookupEntity) throw new ToolInputError({ message: 'Entity lookup is unavailable' });
  const entity = await lookupEntity({ page: screen.id, ...input.entity, id: entityId });
  if (!entity) throw new ToolInputError({ message: `Entity "${entityId}" was not found on ${screen.id}. List the screen's items to get valid ids.` });
  const path = expandRoute({ template: target.routeTemplate, params: entity.params });
  // The screen's own query (such as ?tab=) means nothing on another route. An entity that opens on the screen itself still needs it.
  const query = validatedQuery({ screen, query: { ...input.query, ...entity.query } }, { keepScreenQuery: path === screen.path.split('?')[0] });
  return {
    path: `${path}${query}`,
    ...(entity.control ? { nextAction: entity.control } : {}),
    ...bindSelectionObservation({ page: screen.id, entityId: entity.entityId ?? entityId }, { acknowledgeSelection }),
  };
}

function requireNavigationTarget(
  { screen, type }: { screen: AgentNavigationScreen; type: string },
): AgentNavigationScreen['entityTargets'][number] {
  const published = screen.entityTargets.filter(candidate => screen.routeTemplates.includes(candidate.routeTemplate));
  const target = published.find(candidate => candidate.type === type);
  if (target) return target;
  const opens = published.length ? `It opens: ${published.map(candidate => candidate.type).join(', ')}.` : 'It opens no entities.';
  throw new ToolInputError({ message: `Screen ${screen.id} publishes no destination for a "${type}" entity. ${opens} `
    + 'Open a screen by its path instead. To support this entity, the app must add its type and route to the screen manifest.' });
}

/** Capture the resolved target now, but let the driving layer observe it only after render. */
function bindSelectionObservation(
  { page, entityId }: { page: string; entityId: string },
  { acknowledgeSelection }: { acknowledgeSelection?: AcknowledgePageSelection | undefined } = {},
): Pick<PageNavigationResult, 'acknowledgeSelection' | 'selection'> {
  return acknowledgeSelection
    ? { acknowledgeSelection: () => acknowledgeSelection({ page, entityId }) }
    : { selection: 'unsupported' };
}

/** Verify an explicit link against the very same screen map. No origin, traversal, or free query.
 * Entity links must first be resolved through resolvePageNavigation; this fallback accepts screens.
 * @complexity O(s + q), s screens and q query entries. */
export function validatePageLink(
  { screens, path, query = {} }: { screens: readonly AgentNavigationScreen[]; path: string; query?: Readonly<Record<string, string>> },
  _options = {},
): string {
  const segment = path.trim().replace(/^\/+/, '');
  // An empty segment would match the dashboard's root path instead of an explicit destination.
  if (!segment) throw new Error('Path must name a published admin screen');
  const screen = screens.find(candidate => candidate.id === segment || candidate.path.split('?')[0] === `/${segment}`);
  if (!screen) throw new Error('Not a published admin screen');
  return `${screen.path.split('?')[0]}${validatedQuery({ screen, query })}`;
}
