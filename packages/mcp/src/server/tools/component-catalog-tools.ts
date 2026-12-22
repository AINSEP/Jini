/**
 * @module @jini-ai/mcp/server/tools/component-catalog-tools
 *
 * `search_components` / `describe_component` — the agent-facing discovery half of the
 * interactive-UI loop, proxying `@jini-ai/http-kit`'s `GET /api/components/search` /
 * `GET /api/components/:id` exactly as `tool-catalog-tools.ts` proxies `tool-catalog.ts`.
 *
 * This does not tell the agent how to render anything, only what's registered and its
 * `propsSchema` — an agent still composes an A2UI or MCP-UI message naming the id and props; the
 * host resolves and mounts it. Finding a component id here grants nothing, same posture as the
 * tool catalog's discovery-is-not-permission stance.
 */
import { arg } from '@jini-ai/core';
import { getDaemonJson } from '../daemon-client.js';
import { daemonCallOptions, defineMcpTool, READ_ONLY_ANNOTATIONS, requireString, type McpToolDef } from '../tool-protocol.js';

interface ComponentCatalogSearchResponse {
  readonly hits: ReadonlyArray<{
    readonly id: string;
    readonly provider: string;
    readonly capabilities: readonly string[];
    readonly description?: string;
    readonly score: number;
  }>;
}

/** `search_components` -> `GET /api/components/search` (`packages/daemon/src/http/component-catalog.ts`'s `componentCatalogSearchRoute`). */
const searchPurpose = 'Find charts, tables, and controls available for an interactive display.';
export const searchComponentsTool: McpToolDef = defineMcpTool({
  name: 'search_components',
  purpose: searchPurpose,
  description: [
    searchPurpose,
    'Use when: You need to find a display element for the data or interaction you want to show.',
    "Don't use when: You already have the component id and need its required settings. Use describe_component.",
    'Arguments: Describe what the user should see or do, such as choosing a date from a calendar.',
    'Returns: Ranked candidates with ids, providers, capabilities, descriptions, and scores. Pass a candidate id to describe_component for its settings.',
    'Side effects: Searches the list without adding anything to the display.',
    'Fails when: The query is missing or the list cannot be loaded.',
  ].join('\n'),
  metadata: { title: 'Find interactive display components', search: {
    keywords: 'find search charts graphs widgets components visualizations controls tables picker display calendar component widget chart graph table button buttons checkbox card cards render rendering draw drawing visualize visualization interactive ui shadcn recharts pie bar line',
    queries: [
      'Find a chart component that can show a time series.',
      'Is there an interactive table widget where I can click a row?',
      'Look up a control that lets the user pick a date.',
    ],
  } },
  inputExample: { query: 'tabular list of records that a user can open by clicking a row' },
  inputSchema: { type: 'object', required: ['query'], additionalProperties: false, properties: {
    query: arg.string({ description: 'Describe what the user should see or do. Example: let the user pick one date from a range.' }),
    limit: arg.number({ description: 'Maximum number of results, defaulting to 10.' }, { integer: true, minimum: 1, maximum: 25 }),
  } },
  annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Search the interactive-UI component catalog' },
  handler: async ({ args, ctx }) => {
    const query = requireString({ value: args.query, name: 'query' });
    const params = new URLSearchParams({ q: query });
    if (typeof args.limit === 'number') params.set('limit', String(args.limit));
    const data = await getDaemonJson<ComponentCatalogSearchResponse>(
      { baseUrl: ctx.baseUrl, route: `/api/components/search?${params.toString()}` }, daemonCallOptions({ ctx }),
    );
    return data.hits;
  },
});

/** `describe_component` -> `GET /api/components/:id` (`packages/daemon/src/http/component-catalog.ts`'s `componentCatalogDescribeRoute`). */
const describePurpose = 'Read the settings a specific chart, table, or control accepts.';
export const describeComponentTool: McpToolDef = defineMcpTool({
  name: 'describe_component',
  purpose: describePurpose,
  description: [
    describePurpose,
    'Use when: You have picked a display component and need the fields required to use it.',
    "Don't use when: You are still choosing a display component. Use search_components.",
    'Arguments: Pass the exact component id returned by search_components.',
    'Returns: The provider, capabilities, and rules for the fields to pass when using the component.',
    'Side effects: Reads component details without adding anything to the display or granting access.',
    'Fails when: The component id is missing or unknown, or its details cannot be loaded.',
  ].join('\n'),
  metadata: { title: 'Read display component settings', search: {
    keywords: 'describe component properties props settings fields schema chart widget required options configuration interactive ui render rendering',
    queries: [
      'What fields does this chart component need?',
      'Show the accepted settings for the table widget I picked.',
      'Look up the property rules for this specific control id.',
    ],
  } },
  inputExample: { id: 'chart' },
  inputSchema: { type: 'object', required: ['id'], additionalProperties: false, properties: {
    id: arg.string({ description: 'Component id returned by search_components.' }),
  } },
  annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Describe an interactive-UI component' },
  handler: async ({ args, ctx }) => {
    const id = requireString({ value: args.id, name: 'id' });
    return getDaemonJson({ baseUrl: ctx.baseUrl, route: `/api/components/${encodeURIComponent(id)}` }, daemonCallOptions({ ctx }));
  },
});

/** Both component-catalog discovery tools, ready to pass as `createMcpToolServer`'s `tools` option. */
export const COMPONENT_CATALOG_TOOLS: readonly McpToolDef[] = [searchComponentsTool, describeComponentTool];
