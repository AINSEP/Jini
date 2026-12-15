import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import type { ToolDescriptor } from '@jini-ai/core';
/** Executable contribution admission on the existing plugin loader, never a second loader.
 * Captures stay private until setup succeeds. A sealed generation cannot register from a timer.
 * Tier-3 currently runs with full in-process authority; a hardened worker at this boundary is
 * still to come. */
import { isPluginProviderDeclaration } from './provider-contributions.js';
import {
  PLUGIN_PROVIDER_CAPABILITY,
  type PluginProviderContribution,
} from '@jini-ai/core/contracts/plugin-sdk';
import { createContributionRegistry } from '@jini-ai/core/contribution-registry';
import { normalizeRoute, resolveClaimConflicts, type ExtensionClaim } from './claim-conflicts.js';
import type { PluginManifest } from '@jini-ai/core/contracts/site/host-node';
import type { PluginContributionsSnapshot } from "@jini-ai/core/contracts/site/plugins-host";
import type {
  PluginRouteContribution,
  PluginSdk,
  PluginToolContribution,
  PluginWidgetContribution,
} from '@jini-ai/core/contracts/plugin-sdk';

export const PLUGIN_CONTRIBUTION_CAPABILITIES = ['http.route.register', 'tools.register', 'render.contribute', PLUGIN_PROVIDER_CAPABILITY] as const;
export type { PluginContributionsSnapshot } from "@jini-ai/core/contracts/site/plugins-host";
/** The name used by both the claims gate and the assistant's real registry. */
export function pluginToolIdFor(required: { pluginId: string; name: string }, _optional: Record<string, never> = {}): string {
  return `p_${required.pluginId.replace(/-/g, '_')}__${required.name}`;
}
/** One route segment: a literal word (letters, digits, `_`, `-`) or an Express `:param`. */
const ROUTE_SEGMENT = String.raw`(?:[\w-]+|:[a-zA-Z]\w*)`;
const PLUGIN_ROUTE_PATH = new RegExp(String.raw`^/${ROUTE_SEGMENT}(?:/${ROUTE_SEGMENT})*/?$`);
/** Relative route grammar intentionally excludes wildcard/regex routes: a handler cannot widen
 * its declared claim or leave /api/p/<id>. Express owns parameter matching. */
export function validatePluginRoute(required: { method: string; path: string }, _optional: Record<string, never> = {}): void {
  if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(required.method)) throw new Error('unsupported plugin route method');
  if (!PLUGIN_ROUTE_PATH.test(required.path) && required.path !== '/') throw new Error('unsafe plugin route path');
}

/** Enforces the object-schema contract before and after plugin-controlled JSON serialization.
 * Throws a fixed admission error. O(1) time/space. */
function isObjectSchema(schema: unknown): schema is Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return false;
  return 'type' in schema && schema.type === 'object';
}
function requireObjectSchema({ schema }: { schema: unknown }, _options = {}): Record<string, unknown> {
  if (!isObjectSchema(schema)) throw new Error('plugin tool input schema must describe an object');
  return schema;
}

function serializePluginToolSchema(
  { schema }: { schema: Readonly<Record<string, unknown>> },
  _optional: Record<string, never> = {},
): string {
  requireObjectSchema({ schema });
  // Detach the JSON schema so later plugin mutations cannot alter the assistant contract.
  const json = JSON.stringify(schema);
  if (new TextEncoder().encode(json).byteLength > 65536) throw new Error('plugin tool schema is too large');
  return json;
}

/** Registration and detached snapshots, bounded only when the caller supplies a contribution
 * limit; all runtime surfaces require a manifest claim.
 * SDK capability checks remain in buildCapabilityScopedSdk; this owner checks declarations too. */
export function createPluginContributionCapture(required: { manifest: PluginManifest }, optional: { maxContributions?: number } = {}) {
  const { manifest } = required;
  const routes: PluginRouteContribution[] = [], tools: PluginToolContribution[] = [], widgets: PluginWidgetContribution[] = [];
  const providers: PluginProviderContribution[] = [];
  let sealed = false;
  const limit = optional.maxContributions;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new RangeError('invalid contribution limit');
  const check = () => {
    if (sealed) throw new Error('plugin contribution capture is sealed');
    if (limit !== undefined && routes.length + tools.length + widgets.length + providers.length >= limit) throw new Error('plugin contribution limit reached');
    // Worker proxy currently transports only beforeSave; accepting these there would lose them.
    if (manifest.tier === 'tier-2') throw new Error('worker contributions are not supported yet');
  };
  return {
    providers: capturedProvidersSurface({ manifest, providers }, check),
    routes: capturedRoutesSurface({ manifest, routes }, check),
    tools: capturedToolsSurface({ manifest, tools }, check),
    widgets: capturedWidgetsSurface({ manifest, widgets }, check),
    seal({ sdk }: { sdk: PluginSdk }, _optional: Record<string, never> = {}): PluginContributionsSnapshot {
      sealed = true;
      return Object.freeze({ pluginId: manifest.id, sdk, routes: Object.freeze([...routes]), tools: Object.freeze([...tools]), widgets: Object.freeze([...widgets]), providers: Object.freeze([...providers]) });
    },
  };
}

function named(name: string, declarations: readonly string[] | undefined): void {
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(name) || !declarations?.includes(name)) throw new Error(`undeclared plugin contribution '${name}'`);
}

function capturedProvidersSurface({ manifest, providers }: { manifest: PluginManifest; providers: PluginProviderContribution[] }, check: () => void): PluginSdk['providers'] {
  return { register(value: PluginProviderContribution, _optional: Record<string, never> = {}) {
    check();
    if (manifest.tier !== 'tier-3' || !isPluginProviderDeclaration({ value }) || typeof value.factory !== 'function') throw new Error('invalid plugin provider factory');
    if (!manifest.contributes?.providers?.some(declaration => declaration.contract === value.contract && declaration.id === value.id && declaration.contractVersion === value.contractVersion)) throw new Error('undeclared plugin provider');
    if (providers.some(provider => provider.contract === value.contract && provider.id === value.id)) throw new Error('duplicate plugin provider');
    providers.push(Object.freeze({ contract: value.contract, id: value.id, contractVersion: value.contractVersion, factory: value.factory }));
  } };
}

function capturedRoutesSurface({ manifest, routes }: { manifest: PluginManifest; routes: PluginRouteContribution[] }, check: () => void): PluginSdk['routes'] {
  return { add(value: PluginRouteContribution, _optional: Record<string, never> = {}) {
    check(); validatePluginRoute(value);
    if (!['public','member','admin'].includes(value.access)) throw new Error('invalid plugin route access');
    if (typeof value.handler !== 'function') throw new Error('plugin route handler is required');
    const slot = normalizeRoute({ key: `${value.method} ${value.path}` })[0]!;
    if (!manifest.contributes?.routes?.some(key => normalizeRoute({ key }).includes(slot))) throw new Error(`undeclared plugin route '${slot}'`);
    if (routes.some(route => normalizeRoute({ key: `${route.method} ${route.path}` }).includes(slot))) throw new Error('duplicate plugin route');
    routes.push(Object.freeze({ ...value }));
  } };
}

function capturedToolsSurface({ manifest, tools }: { manifest: PluginManifest; tools: PluginToolContribution[] }, check: () => void): PluginSdk['tools'] {
  return { add(value: PluginToolContribution, _optional: Record<string, never> = {}) {
    check(); named(value.name, manifest.contributes?.tools);
    if (tools.some(tool => tool.name === value.name)) throw new Error('duplicate plugin tool');
    if (typeof value.handler !== 'function' || typeof value.description !== 'string' || !value.description.trim() || value.description.length > 8000) throw new Error('plugin tool handler and description are required');
    const json = serializePluginToolSchema({ schema: value.inputSchema });
    const captured = { ...value };
    // Only the host's Agent Plugin projection may supply prevalidated example metadata.
    Reflect.deleteProperty(captured, 'inputExample');
    const inputSchema = requireObjectSchema({ schema: JSON.parse(json) });
    tools.push(Object.freeze({ ...captured, inputSchema }));
  } };
}

function capturedWidgetsSurface({ manifest, widgets }: { manifest: PluginManifest; widgets: PluginWidgetContribution[] }, check: () => void): PluginSdk['widgets'] {
  return { add(value: PluginWidgetContribution, _optional: Record<string, never> = {}) {
    check(); named(value.name, manifest.contributes?.widgets);
    if (typeof value.render !== 'function' || widgets.some(widget => widget.name === value.name)) throw new Error('invalid or duplicate plugin widget');
    widgets.push(Object.freeze({ ...value }));
  } };
}

interface HostedPluginContributions extends Omit<PluginContributionsSnapshot, 'tools'> {
  readonly tools: readonly (PluginToolContribution & Pick<ToolDescriptor, 'inputExample'>)[];
}

export interface PluginContributionRegistry {
  replace(required: { contributions: HostedPluginContributions }, optional?: Record<string, never>): void;
  detach(required: { pluginId: string }, optional?: Record<string, never>): void;
  list(required: Record<string, never>, optional?: Record<string, never>): readonly HostedPluginContributions[];
  subscribe(required: { onChanged: () => void }, optional?: Record<string, never>): () => void;
}
/** Reuses core's contribution owner and the existing conflict detector. Replacement and detach
 * rebuild a small plugin collection atomically; readers always see complete generations. */
export function createPluginContributionRegistry(_required: Record<string, never>, _optional: Record<string, never> = {}): PluginContributionRegistry {
  const registry = createContributionRegistry<HostedPluginContributions, string>({ keyOf: ({ contribution }) => contribution.pluginId });
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  return {
    subscribe({ onChanged }) { listeners.add(onChanged); return () => { listeners.delete(onChanged); }; },
    replace({ contributions }) {
      const next = [...registry.list({}).filter(row => row.pluginId !== contributions.pluginId), contributions];
      const owners = next.map(row => ({ id: row.pluginId, claims: [
        ...row.tools.map(tool => ({ kind: 'tool', key: pluginToolIdFor({ pluginId: row.pluginId, name: tool.name }), mode: 'exclusive' } as ExtensionClaim)),
        ...row.widgets.map(widget => ({ kind: 'widget', key: widget.name, mode: 'exclusive' } as ExtensionClaim)),
        // Provider identity is exclusive within one contract; the same claim key as plugin-claims.ts.
        ...(row.providers ?? []).map(provider => ({ kind: 'provider', key: `${provider.contract}:${provider.id}`, mode: 'exclusive' } as ExtensionClaim)),
      ] }));
      if (resolveClaimConflicts({ owners }).refused.size) throw new Error('plugin contribution collision');
      const previous = registry.list({});
      registry.register({ contribution: contributions });
      try { notify(); } catch (error) {
        registry.clear({});
        for (const contribution of previous) registry.register({ contribution });
        notify();
        throw error;
      }
    },
    detach({ pluginId }) {
      const retained = registry.list({}).filter(row => row.pluginId !== pluginId);
      registry.clear({});
      for (const contribution of retained) registry.register({ contribution });
      notify();
    },
    list: (input) => registry.list(input),
  };
}

/** Resolves only named public fragments, isolating failures and bounding the awaited work.
 * Validation is an injected host renderer port; plugins cannot substitute their own validator.
 * Client enhancement JS is still pending: it waits for an owner amendment. */
export async function renderPluginWidgetFragments(required: {
  registry: PluginContributionRegistry; names: readonly string[]; workspaceId: string;
  isEnabled: (required: { pluginId: string }, optional?: Record<string, never>) => Promise<boolean>;
  validateHtml: (required: { html: string }, optional?: Record<string, never>) => string;
}, optional: { timeoutMs?: number; onError?: (required: { pluginId: string; widgetName: string; error: unknown }, optional?: Record<string, never>) => void } = {}): Promise<Readonly<Record<string, string>>> {
  const names = [...new Set(required.names)];
  if (names.length > 32) throw new Error('too many plugin widget placements');
  const timeoutMs = optional.timeoutMs ?? 2000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new RangeError('invalid widget timeout');
  const fragments: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const snapshot of required.registry.list({})) {
    const selected = snapshot.widgets.filter(widget => names.includes(widget.name));
    if (!selected.length || !await required.isEnabled({ pluginId: snapshot.pluginId })) continue;
    await Promise.all(selected.map(async widget => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const controller = new AbortController();
      try {
        const html = await Promise.race([
          Promise.resolve().then(() => widget.render({ pluginId: snapshot.pluginId, sdk: snapshot.sdk, auth: { access: 'public', workspaceId: required.workspaceId }, signal: controller.signal }, {})),
          new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('widget timeout')); }, timeoutMs); }),
        ]);
        if (typeof html !== 'string' || !required.registry.list({}).includes(snapshot) || !await required.isEnabled({ pluginId: snapshot.pluginId })) return;
        fragments[widget.name] = required.validateHtml({ html });
      } catch (error) {
        (optional.onError ?? (({ pluginId, widgetName, error: failureError }) => console.warn(`[plugins] Plugin '${pluginId}' widget '${widgetName}' failed`, describeErrorForLog({ err: failureError }))))({ pluginId: snapshot.pluginId, widgetName: widget.name, error }, {});
        fragments[widget.name] = '';
      } finally { if (timer !== undefined) clearTimeout(timer); }
    }));
  }
  return fragments;
}
