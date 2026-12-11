import type {
  AgentRouteAccess, AgentRouteEntry, AgentRouteExecutionOptions, AgentRouteLanding, AgentRouteTablePort,
} from '@jini-ai/core/contracts/site/agentic';
import { panelHref } from '../manifest/rules.js';
import type { AdminPanel } from '../manifest/types.js';
import { matchRoute, stripTrailingSlash } from './rules.js';

type Empty = Record<string, never>;

type MountedPanel = { readonly isDirty: boolean };

type AdminAgentDirtyEffects =
  | { readonly hasUnsavedChanges: (required: Empty) => boolean; readonly readMountedPanels?: undefined }
  // The dock can keep a previous panel mounted. The default reads all live mounted panels.
  | { readonly hasUnsavedChanges?: undefined; readonly readMountedPanels: (required: Empty) => readonly MountedPanel[] };

/** Host effects for the panel table. The permission evaluator is authoritative. */
export type AdminAgentRouteEffects = AdminAgentDirtyEffects & {
  authorize(required: { readonly permission: string }, options?: AgentRouteExecutionOptions): boolean | Promise<boolean>;
  /** Apply the route and any redirects. Resolve once the host is ready to observe the landing. */
  navigate(required: { readonly routePath: string }, options?: AgentRouteExecutionOptions): void | Promise<void>;
  /** Omit when the host cannot confirm navigation. Otherwise return the observed id or route path,
   * an unconfirmed result, or a typed redirect failure such as a runtime 403 or 404. */
  readLanding?(required: { readonly routeId: string }, options?: AgentRouteExecutionOptions): AgentRouteLanding | Promise<AgentRouteLanding>;
  readonly logRefusal?: NonNullable<AgentRouteTablePort['logRefusal']>;
};

export interface CreateAdminAgentRouteTableRequired {
  /** The shell's capability-wired panel table, before permission-based visibility filtering. */
  readonly panels: readonly AdminPanel[];
  readonly effects: AdminAgentRouteEffects;
  /** The host's root panel, as bound to the shell. */
  readonly defaultPanelId?: string;
}

function accessFor({ panel }: { panel: AdminPanel }): AgentRouteAccess | undefined {
  const allOf = panel.permissions ?? [];
  const anyOf = panel.anyOfPermissions ?? [];
  if (allOf.length || anyOf.length) return { allOf, anyOf };
  return panel.agentNavigation;
}

function makeEntry({ panel, path, view }: { panel: AdminPanel; path: string; view: string | null }): AgentRouteEntry {
  const access = accessFor({ panel });
  return {
    id: view === null ? panel.id : `${panel.id}:${view}`,
    path,
    ...(access === undefined ? {} : { access }),
    ...(panel.allowedQueryParams === undefined ? {} : { allowedQueryParams: panel.allowedQueryParams }),
  };
}

function resolveEntry(
  { panels, path, defaultPanelId }: { panels: readonly AdminPanel[]; path: string; defaultPanelId: string },
): AgentRouteEntry | undefined {
  if (!path.startsWith('/')) return undefined;
  const matched = matchRoute({ panels, routePath: path });
  const isRoot = path.split('/').every(segment => segment === '');
  const panelId = isRoot ? defaultPanelId : matched.panelId;
  const panel = panels.find(candidate => candidate.id === panelId);
  if (panel) return makeEntry({ panel, path, view: matched.view });
  if (isRoot) return undefined;

  // A real match takes precedence over an alias so an alias cannot shadow a protected route.
  const aliasPath = stripTrailingSlash({ pathname: path });
  const alias = panels.find(candidate => candidate.agentAliases?.includes(aliasPath));
  if (!alias) return undefined;
  return makeEntry({ panel: alias, path: panelHref({ panelId: alias.id }, { defaultPanelId }), view: null });
}

async function authorizeEntry(
  { effects, entry }: { effects: AdminAgentRouteEffects; entry: AgentRouteEntry },
  options: AgentRouteExecutionOptions = {},
): Promise<boolean> {
  const access = entry.access;
  if (access === undefined) return false;
  if (access === 'public') return true;
  const all = await Promise.all((access.allOf ?? []).map(permission => effects.authorize({ permission }, options)));
  if (all.some(granted => !granted)) return false;
  const any = await Promise.all((access.anyOf ?? []).map(permission => effects.authorize({ permission }, options)));
  return any.length === 0 || any.some(Boolean);
}

function hasUnsavedChanges({ effects }: { effects: AdminAgentRouteEffects }): boolean {
  if (effects.hasUnsavedChanges) return effects.hasUnsavedChanges({});
  return effects.readMountedPanels({}).some(panel => panel.isDirty);
}

/** Adapt the same panel declarations used by the shell without maintaining a second route list. */
export function createAdminAgentRouteTable(
  { panels, effects, defaultPanelId = 'dashboard' }: CreateAdminAgentRouteTableRequired,
): AgentRouteTablePort {
  const resolve = ({ path }: { path: string }) => resolveEntry({ panels, path, defaultPanelId });
  return {
    resolve,
    canonicalize: ({ routeId }) => resolve({ path: routeId.split('?')[0]! })?.id,
    authorize: ({ entry }, options) => authorizeEntry({ effects, entry }, options),
    hasUnsavedChanges: () => hasUnsavedChanges({ effects }),
    open: async ({ routeId, path }, options) => {
      // Re-match the concrete path at the effect boundary against the id pinned before authorization.
      const current = resolve({ path: path.split('?')[0]! });
      if (current?.id !== routeId) return { ok: false, code: 'not-found' };
      await effects.navigate({ routePath: path }, options);
      return effects.readLanding?.({ routeId }, options) ?? { ok: true, confirmation: 'unsupported' };
    },
    ...(effects.logRefusal === undefined ? {} : { logRefusal: effects.logRefusal }),
  };
}
