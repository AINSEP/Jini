/**
 * @file The synthetic Sync fixture: one grant authority, one local host and one server host,
 * composed into a scoped client with deterministic ids.
 *
 * Everything is in memory and deterministic. It proves the replication contract; it is never
 * evidence that a durable SQLite, IndexedDB or server adapter works. The same instance exposes
 * both hosts and the injector so a test can script a disconnect, a duplicate, a stale cursor or a
 * mid-commit failure and then inspect exactly what survived.
 */
import type { SyncGrant, SyncScope } from '../core/contracts.js';
import { createDataSync, type DataSync } from '../core/client.js';
import { normalizeSyncScope } from '../core/scope.js';
import type { SyncGrantAuthorization, SyncLocalHost, SyncServerHost } from '../core/ports.js';
import { createMutableGrantAuthorization, type MutableGrantAuthorization } from './authorization.js';
import { createSyncBarrier, type SyncBarrier } from './barrier.js';
import { createFaultInjector, type FaultInjector } from './faults.js';
import { createInMemoryLocalHost } from './local-host.js';
import { createInMemoryServerHost } from './server-host.js';

/** One synthetic record type the fixture replicates. */
export interface SyntheticNote {
  readonly title: string;
  readonly body: string;
}

/** The fixture partition: a synthetic app, environment, actor and target that do not exist. */
export const SYNTHETIC_SYNC_SCOPE: SyncScope = Object.freeze({
  appId: 'synthetic-app',
  environment: 'preview',
  actorId: 'synthetic-actor',
  targetId: 'synthetic-target',
});

/** What a test binds and drives. */
export interface SyntheticSyncFixture {
  readonly scope: SyncScope;
  readonly client: DataSync<SyntheticNote>;
  readonly local: SyncLocalHost<SyntheticNote>;
  readonly server: SyncServerHost<SyntheticNote>;
  readonly authorization: MutableGrantAuthorization;
  readonly faults: FaultInjector;
  /** Holds a chosen host commit at a real `await` so a test can sign out mid-flight. */
  readonly barrier: SyncBarrier;
  /** Issues a fresh epoch for the fixture scope, signs the client in and returns the grant. */
  signIn(): Promise<SyncGrant>;
  /** Ends access on both the authority and the client. */
  signOut(): Promise<void>;
  /** The grant authority, narrowed to the read-only port a host commit sees. */
  readonly grantAuthority: SyncGrantAuthorization;
}

/** Options for {@link createSyntheticSyncFixture}; every field has a deterministic default. */
export interface SyntheticSyncFixtureOptions {
  readonly scope?: Partial<SyncScope>;
  /** Server change retention; a cursor older than this expires. */
  readonly retention?: number;
  readonly pageSize?: number;
}

/**
 * Creates the fixture. The client is not signed in yet; call `signIn` for a fresh grant.
 *
 * @example
 * const fixture = createSyntheticSyncFixture();
 * await fixture.signIn();
 * await fixture.client.write({ id: 'note-1', value: { title: 'Hi', body: 'there' } });
 * await fixture.client.syncNow();
 * @complexity O(1) construction.
 */
export function createSyntheticSyncFixture(required: SyntheticSyncFixtureOptions = {}): SyntheticSyncFixture {
  const scope = normalizeSyncScope({ scope: { ...SYNTHETIC_SYNC_SCOPE, ...required.scope } });
  const authorization = createMutableGrantAuthorization();
  const faults = createFaultInjector();
  const barrier = createSyncBarrier();
  let next = 0;
  const local = createInMemoryLocalHost<SyntheticNote>({ authorization, faults, barrier });
  const server = createInMemoryServerHost<SyntheticNote>({
    authorization, faults,
    ...(required.retention === undefined ? {} : { retention: required.retention }),
    ...(required.pageSize === undefined ? {} : { pageSize: required.pageSize }),
  });
  const client = createDataSync<SyntheticNote>({
    local, server, authorization, scope,
    newId: { newId: () => `mutation-${++next}` },
  });
  return {
    scope, client, local, server, authorization, faults, barrier, grantAuthority: authorization,
    async signIn(): Promise<SyncGrant> {
      const epoch = authorization.grant({ scope });
      const grant: SyncGrant = Object.freeze({ scope, epoch });
      await client.signIn({ grant });
      return grant;
    },
    async signOut(): Promise<void> {
      authorization.revoke({ scope });
      await client.signOut();
    },
  };
}
