import { discoveryInputSignature } from '@jini-ai/core/tool-call-text';
import type { ToolCatalogQuery } from '@jini-ai/daemon/http';
import {
  createSqliteToolSearchEngine,
  getToolCatalogEntry,
  type ToolCatalogEntry,
  type ToolCatalogSqliteDb,
  type ToolSearchEngine,
} from '@jini-ai/registry/tool-catalog/sqlite';
import type { FeatureBuildContext } from './feature.js';

function describeLocalToolCatalogEntry({ context, entry, id }: {
  context: FeatureBuildContext; entry: ToolCatalogEntry | null; id: string;
}) {
  if (entry === null) return null;
  const registeredDescriptor = context.kernel.registry.list({}).find(tool => tool.id === id);
  return registeredDescriptor === undefined ? entry : { ...entry, registeredDescriptor };
}

function defaultToolSearch(sqlite: () => { readonly connection: ToolCatalogSqliteDb }) {
  const { connection: db } = sqlite();
  return { engine: createSqliteToolSearchEngine({ db }), readEntry: (id: string) => getToolCatalogEntry({ db, id }) };
}

function catalogEntries(context: FeatureBuildContext): ToolCatalogEntry[] {
  return context.kernel.registry.list({}).flatMap(descriptor => descriptor.metadata?.callerScope === 'host-only' ? [] : [{
    id: descriptor.id,
    description: descriptor.description ?? descriptor.id,
    source: 'first-party',
    ...(descriptor.inputSchema === undefined ? {} : { inputSchema: descriptor.inputSchema }),
  }]);
}

export function createLocalToolCatalog({ context, searchEngine, sqlite }: {
  context: FeatureBuildContext; searchEngine: ToolSearchEngine | undefined;
  /** Resolves the kernel's sqlite storage, throwing the feature's own error under memory storage. */
  sqlite: () => { readonly connection: ToolCatalogSqliteDb };
}) {
  let entries = new Map<string, ToolCatalogEntry>();
  const { engine, readEntry } = searchEngine === undefined
    ? defaultToolSearch(sqlite)
    : { engine: searchEngine, readEntry: (id: string) => entries.get(id) ?? null };
  const catalog: ToolCatalogQuery = {
    search: ({ query }, { limit = 10 } = {}) => engine.search(query, { limit }).flatMap(({ id, score }) => {
      // The engine supplies rank. The seeded snapshot supplies visibility and the published fields.
      // With FTS5, generate the preview from the persisted schema just as the direct SQLite query does.
      const entry = readEntry(id);
      if (entry === null) return [];
      const { description, source, inputSchema } = entry;
      return [{ id, description, source, score, inputSignature: discoveryInputSignature({ inputSchema }) }];
    }),
    describe: ({ id }) => describeLocalToolCatalogEntry({ context, entry: readEntry(id), id }),
  };
  return {
    catalog,
    index: () => {
      const snapshot = catalogEntries(context);
      engine.index(snapshot);
      if (searchEngine !== undefined) entries = new Map(snapshot.map(entry => [entry.id, entry]));
    },
  };
}
