/** Rows and analyzed documents shared by the adapter tests; analyzed the way the core ranker does it. */
import type { ToolSearchEngineDocument, ToolSearchEngineField } from '@jini-ai/core/tool-search-ranker';

export const ENGINE_ROWS = [
  { id: 'campaigns.create', description: 'Create a campaign' },
  { id: 'campaigns.pause', description: 'Pause a running campaign' },
  { id: 'theme.set', description: 'Set the colour theme' },
  { id: 'themes.list', description: 'List the saved themes' },
] as const;

export const ENGINE_FIELDS: readonly ToolSearchEngineField[] = [{ name: 'id', weight: 6 }, { name: 'description', weight: 1 }];

export const ENGINE_DOCUMENTS: readonly ToolSearchEngineDocument[] = [
  { id: 0, fields: [['campaign', 'creat', '=campaigns.create'], ['creat', 'a', 'campaign']] },
  { id: 1, fields: [['campaign', 'paus', '=campaigns.pause'], ['paus', 'a', 'run', 'campaign']] },
  { id: 2, fields: [['theme', 'set', '=theme.set'], ['set', 'the', 'colour', 'theme']] },
  { id: 3, fields: [['themes', 'list', '=themes.list'], ['list', 'the', 'save', 'themes']] },
];

/** Hits sorted by id, so tests compare sets without depending on the engine's own order. */
export function byId<T extends { id: number }>(hits: readonly T[]): T[] {
  return [...hits].sort((a, b) => a.id - b.id);
}
