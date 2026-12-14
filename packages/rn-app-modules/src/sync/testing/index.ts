/**
 * @file Synthetic Sync fixtures and deterministic in-memory hosts for previews and contract tests.
 *
 * No provider transport, credential or network call exists in this entry. Nothing here is
 * evidence that a durable adapter works.
 */
export { createMutableGrantAuthorization } from './authorization.js';
export type { MutableGrantAuthorization } from './authorization.js';
export { createSyncBarrier } from './barrier.js';
export type { BarrierOperation, SyncBarrier } from './barrier.js';
export { createFaultInjector, InjectedFault } from './faults.js';
export type { FaultInjector, FaultPoint } from './faults.js';
export { createInMemoryLocalHost } from './local-host.js';
export type { InMemoryLocalHostOptions } from './local-host.js';
export { createInMemoryServerHost } from './server-host.js';
export type { InMemoryServerHostOptions } from './server-host.js';
export { createSyntheticSyncFixture, SYNTHETIC_SYNC_SCOPE } from './fixture.js';
export type {
  SyntheticNote, SyntheticSyncFixture, SyntheticSyncFixtureOptions,
} from './fixture.js';
