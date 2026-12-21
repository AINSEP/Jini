import type { GuidePointer, GuideTopic } from '@jini-ai/core/contracts/site/agentic-core';

export interface AppMapRoute {
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly parentId?: string;
}

export interface AppMapTool {
  readonly name: string;
  readonly description: string;
  /** The published JSON Schema from discovery, including boolean schemas. */
  readonly inputSchema: unknown;
  readonly routeIds?: readonly string[] | undefined;
}

export interface AppMapPorts {
  readonly nav: { list(input: Record<string, never>): readonly AppMapRoute[] };
  readonly tools: { list(input: Record<string, never>): readonly AppMapTool[] };
}

export interface AppMapOptions {
  readonly prose?: {
    readonly pages?: Readonly<Record<string, string>>;
    readonly tools?: Readonly<Record<string, string>>;
  };
  /** Page id to tool names. These associations supplement registry metadata. */
  readonly pageTools?: Readonly<Record<string, readonly string[]>>;
}

export interface AppMapPointer extends GuidePointer {
  readonly inputSchema?: unknown;
  readonly explanation?: string;
}

export interface AppMapTopic extends GuideTopic {
  readonly pointers: readonly AppMapPointer[];
}

export interface AppMap {
  readonly readTopics: () => readonly AppMapTopic[];
}

export interface AppMapDrift {
  readonly pagesWithoutProse: readonly string[];
  readonly proseForMissingPages: readonly string[];
  readonly toolsWithoutPage: readonly string[];
  /** Unknown tool names in prose or bindings, and unknown route ids in bindings. */
  readonly staleNames: readonly string[];
}

const INDEX_ID = 'app-map';
const NO_DESCRIPTION = '(no description yet)';

function pageTopicId(id: string): string {
  // Keep common ids readable. The separate escape prefix preserves opaque ids without collisions.
  if (/^[a-z0-9-]{1,55}$/.test(id)) return `app-page-${id}`;
  return `app-route-x-${Array.from(id, char => char.codePointAt(0)!.toString(16).padStart(6, '0')).join('')}`;
}

function lookup<T>(entries: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  // Route ids and tool names may coincide with Object.prototype keys.
  return entries && Object.hasOwn(entries, key) ? entries[key] : undefined;
}

function snapshot({ nav, tools }: AppMapPorts, { pageTools = {} }: AppMapOptions) {
  const routes = nav.list({});
  const registry = tools.list({});
  const bindings = new Map<string, Set<string>>();
  for (const tool of registry) bindings.set(tool.name, new Set(tool.routeIds));
  for (const [route, names] of Object.entries(pageTools)) {
    for (const name of names) {
      // A stale binding cannot advertise a tool removed from the registry.
      bindings.get(name)?.add(route);
    }
  }
  return { routes, registry, bindings };
}

function pageList(routes: readonly AppMapRoute[]): string {
  return routes.map(route => `- ${route.title} (${route.path}) — topic ${pageTopicId(route.id)}`).join('\n') || '(none)';
}

function pageTopic(route: AppMapRoute, routes: readonly AppMapRoute[], pointers: readonly AppMapPointer[], options: AppMapOptions): AppMapTopic {
  const purpose = lookup(options.prose?.pages, route.id)?.trim() || NO_DESCRIPTION;
  const children = routes.filter(child => child.parentId === route.id);
  return {
    id: pageTopicId(route.id),
    title: route.title,
    summary: `${route.path} — ${purpose}`,
    explanation: `Path: ${route.path}\nPurpose: ${purpose}\nChild pages:\n${pageList(children)}`,
    permissions: [],
    pointers,
    workflows: [],
  };
}

function pagePointers(registry: readonly AppMapTool[], bindings: ReadonlyMap<string, ReadonlySet<string>>, options: AppMapOptions) {
  const pointers = new Map<string, AppMapPointer[]>();
  for (const tool of registry) {
    const prose = lookup(options.prose?.tools, tool.name)?.trim();
    const pointer: AppMapPointer = {
      label: tool.description,
      tool: tool.name,
      inputSchema: tool.inputSchema,
      permissions: [],
      ...(prose ? { explanation: prose } : {}),
    };
    for (const route of bindings.get(tool.name)!) {
      const current = pointers.get(route) ?? [];
      current.push(pointer);
      pointers.set(route, current);
    }
  }
  return pointers;
}

/** Read caller-visible navigation and public tool descriptors fresh on every topic read.
 * @example createAppMap({ nav, tools }, { prose }).readTopics();
 */
export function createAppMap(ports: AppMapPorts, options: AppMapOptions = {}): AppMap {
  return {
    readTopics: () => {
      const { routes, registry, bindings } = snapshot(ports, options);
      const pointers = pagePointers(registry, bindings, options);
      return [{
        id: INDEX_ID,
        title: 'App map',
        summary: 'Find pages and their tools. Explain the relevant page topic before acting.',
        explanation: pageList(routes),
        permissions: [],
        pointers: [],
        workflows: [],
      }, ...routes.map(route => pageTopic(route, routes, pointers.get(route.id) ?? [], options))];
    },
  };
}

function staleNames(ports: ReturnType<typeof snapshot>, options: AppMapOptions, routeIds: ReadonlySet<string>): string[] {
  const { bindings, registry } = ports;
  const pageTools = options.pageTools ?? {};
  const toolNames = [...Object.keys(options.prose?.tools ?? {}), ...Object.values(pageTools).flat()];
  const referencedRoutes = [...Object.keys(pageTools), ...registry.flatMap(tool => tool.routeIds ?? [])];
  return [...new Set([
    ...toolNames.filter(name => !bindings.has(name)),
    ...referencedRoutes.filter(id => !routeIds.has(id)),
  ])];
}

/** Compare host prose and bindings against a fresh registry snapshot. Drift is advisory.
 * @example checkAppMap({ nav, tools }, { prose, pageTools });
 */
export function checkAppMap(ports: AppMapPorts, options: AppMapOptions = {}): AppMapDrift {
  const current = snapshot(ports, options);
  const { routes, registry, bindings } = current;
  const routeIds = new Set(routes.map(route => route.id));
  return {
    pagesWithoutProse: routes.filter(route => !lookup(options.prose?.pages, route.id)?.trim()).map(route => route.id),
    proseForMissingPages: Object.keys(options.prose?.pages ?? {}).filter(id => !routeIds.has(id)),
    toolsWithoutPage: registry.filter(tool => ![...bindings.get(tool.name)!].some(id => routeIds.has(id))).map(tool => tool.name),
    staleNames: staleNames(current, options, routeIds),
  };
}
