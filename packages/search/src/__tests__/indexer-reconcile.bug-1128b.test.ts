import { expect, it } from 'vitest';
import { createProviderRegistry } from '@jini-ai/core/provider-registry';
import { SEARCH_CONTRACT } from '../contract.js';
import type { SearchProvider } from '@jini-ai/core/contracts/site/search';
import { createSearchIndexer } from '../indexer.js';
import { createSqlSearchIndexStore } from '../site/index-state-store.js';
import { embeddedDialects, TABLES } from '../site/__tests__/support/dialects.js';
import { contextFor, key, makeProvider, SITE, WS } from './fakes/index.js';
import { ACTIVE, row } from './indexer-fixtures.js';

const sqlite = embeddedDialects()[0]!;

it('BUG Q-JB01-34: an older pending task does not starve a completed task across bounded reconcile passes', async () => {
  let time = 10;
  const now = () => time;
  const { indexState, targets } = createSqlSearchIndexStore({ kernel: sqlite.make(), tables: TABLES, now });
  await targets.setBuilding({ target: ACTIVE });
  const provider = makeProvider({ id: ACTIVE.providerId, asyncIndexing: true, withAwaitTask: true });
  provider.taskStates.set('still-running', 'pending');
  provider.taskStates.set('finished', 'succeeded');
  const registry = createProviderRegistry<SearchProvider>({ contract: SEARCH_CONTRACT });
  registry.register({ definition: { id: provider.provider.id, provider: provider.provider } });
  const indexer = createSearchIndexer({
    registry, state: indexState, targets, sources: [], now,
    resolveSiteId: async () => SITE, contextFor: async args => contextFor(args),
  });
  const older = row({ documentId: 'older', status: 'pending', taskId: 'still-running', updatedAtMs: 1 });
  const later = row({ documentId: 'later', status: 'pending', taskId: 'finished', updatedAtMs: 2 });
  await indexState.put({ row: older });
  await indexState.put({ row: later });

  await indexer.reconcile({ siteId: SITE, workspaceId: WS }, { limit: 1 });
  time += 10;
  await indexer.reconcile({ siteId: SITE, workspaceId: WS }, { limit: 1 });

  expect((await indexState.get({ target: ACTIVE, key: key('later') }))?.status).toBe('indexed');
  expect((await indexState.get({ target: ACTIVE, key: key('older') }))?.status).toBe('pending');
});
