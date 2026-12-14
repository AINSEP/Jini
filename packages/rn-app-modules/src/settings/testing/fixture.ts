/**
 * @file The synthetic Settings fixture: one canonical in-memory ledger, one fake host, one shared
 * session and app-facing clients over deterministic time and ids.
 *
 * Mode is always `preview`, and the partition is always `preview`: `test` and `live` scopes are
 * refused at this boundary. There is no production adapter, network or real tenant. The fixture
 * proves the boundary contract; it is never evidence that a host's durable settings work.
 */
import { InMemorySettingsRepo } from '@jini-ai/core/settings';
import type { SettingDefinitionRecord, SettingsWriteServiceDeps } from '@jini-ai/core/settings';
import {
  createSettingsClient, createSettingsSession, normalizeSettingsScope, settingsScopeKey,
  type SettingsClient, type SettingsScope, type SettingsSession,
} from '../core/index.js';
import { SettingsInputError } from '../core/index.js';
import { createFakeSettingsHost, SYNTHETIC_SETTINGS_PERMISSIONS, type FakeSettingsHost } from './fake-host.js';
import {
  createSyntheticSettingsClock, createSyntheticSettingsIdGenerator, SYNTHETIC_SETTINGS_DEFINITION,
  SYNTHETIC_SETTINGS_NAMESPACE, SYNTHETIC_SETTINGS_SCOPE, type SyntheticSettingsClock,
} from './synthetic.js';

/** A client partition choice inside the fixture. Only the preview environment is accepted. */
export interface SyntheticSettingsScopeChoice {
  readonly appId?: string;
  readonly workspaceId?: string;
  readonly actorId?: string;
  /** Typed as preview so the test/live refusal is visible before runtime. */
  readonly environment?: 'preview';
}

/** Options for {@link createSyntheticSettingsFixture}; every field has a deterministic default. */
export interface SyntheticSettingsFixtureOptions {
  readonly appId?: string;
  readonly workspaceId?: string;
  readonly actorId?: string;
  readonly nowMs?: number;
  /** Definitions to seed; defaults to the one synthetic greeting definition. */
  readonly definitions?: readonly SettingDefinitionRecord[];
}

/** What a preview or test binds. */
export interface SyntheticSettingsFixture {
  readonly mode: 'preview';
  readonly scope: SettingsScope;
  readonly namespace: string;
  readonly repo: InMemorySettingsRepo;
  readonly session: SettingsSession;
  readonly host: FakeSettingsHost;
  readonly deps: SettingsWriteServiceDeps;
  readonly clock: SyntheticSettingsClock;
  readonly client: SettingsClient;
  /** A client for another app, workspace or actor over the SAME ledger and session. */
  clientFor(choice?: SyntheticSettingsScopeChoice): SettingsClient;
  /** Revokes the partition's grant and the host's grant for its actor. */
  revoke(choice?: SyntheticSettingsScopeChoice): void;
  /** Re-opens a revoked partition without moving its feed cursor. */
  grant(choice?: SyntheticSettingsScopeChoice): void;
  closeKillSwitch(): void;
  openKillSwitch(): void;
}

/** The preview fake must never be pointed at a host's real test or live partition. */
function assertPreviewOnly({ environment }: { environment: unknown }): void {
  if (environment !== undefined && environment !== 'preview') {
    throw new SettingsInputError({ message: 'the synthetic fixture is preview-only; bind a host repo for test or live data' });
  }
}

/**
 * Creates the preview fixture.
 *
 * @example
 * const fixture = createSyntheticSettingsFixture();
 * const row = await fixture.client.readLayer({ key: SYNTHETIC_SETTINGS_KEY, scope: 'workspace' });
 * @complexity O(1) construction.
 */
export function createSyntheticSettingsFixture(required: SyntheticSettingsFixtureOptions = {}): SyntheticSettingsFixture {
  // A JavaScript caller can pass an environment the type does not declare; refuse it anyway.
  assertPreviewOnly({ environment: (required as Record<string, unknown>).environment });
  const baseScope = normalizeSettingsScope({
    scope: {
      appId: required.appId ?? SYNTHETIC_SETTINGS_SCOPE.appId,
      environment: 'preview',
      workspaceId: required.workspaceId ?? SYNTHETIC_SETTINGS_SCOPE.workspaceId,
      actorId: required.actorId ?? SYNTHETIC_SETTINGS_SCOPE.actorId,
    },
  });
  const repo = new InMemorySettingsRepo({
    definitions: required.definitions === undefined ? [SYNTHETIC_SETTINGS_DEFINITION] : [...required.definitions],
  });
  const session = createSettingsSession();
  const host = createFakeSettingsHost({ appId: baseScope.appId, environment: 'preview' });
  const clock = createSyntheticSettingsClock(required.nowMs === undefined ? {} : { nowMs: required.nowMs });
  const deps: SettingsWriteServiceDeps = {
    repo,
    clock,
    ids: createSyntheticSettingsIdGenerator(),
    authorize: host.authorize,
    principals: host.principals,
  };
  const scopeFor = (choice: SyntheticSettingsScopeChoice = {}): SettingsScope => {
    assertPreviewOnly({ environment: (choice as Record<string, unknown>).environment });
    return normalizeSettingsScope({
      scope: {
        appId: choice.appId ?? baseScope.appId,
        environment: 'preview',
        workspaceId: choice.workspaceId ?? baseScope.workspaceId,
        actorId: choice.actorId ?? baseScope.actorId,
      },
    });
  };
  const clientFor = (choice: SyntheticSettingsScopeChoice = {}): SettingsClient => createSettingsClient({
    deps,
    policy: host.policy,
    permissions: SYNTHETIC_SETTINGS_PERMISSIONS,
    session,
    scope: scopeFor(choice),
  });
  return {
    mode: 'preview',
    scope: baseScope,
    namespace: SYNTHETIC_SETTINGS_NAMESPACE,
    repo,
    session,
    host,
    deps,
    clock,
    client: clientFor(),
    clientFor,
    revoke: (choice = {}) => {
      const target = scopeFor(choice);
      host.revokePrincipal({ principalId: target.actorId, appId: target.appId, environment: target.environment });
      session.revoke({ partitionKey: settingsScopeKey({ scope: target }) });
    },
    grant: (choice = {}) => {
      const target = scopeFor(choice);
      host.restorePrincipal({ principalId: target.actorId, appId: target.appId, environment: target.environment });
      session.grant({ partitionKey: settingsScopeKey({ scope: target }) });
    },
    closeKillSwitch: () => host.closeKillSwitch(),
    openKillSwitch: () => host.openKillSwitch(),
  };
}
