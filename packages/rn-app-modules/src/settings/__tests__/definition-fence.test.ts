/**
 * @file Definition-fence regressions for the synthetic app-facing Settings boundary.
 *
 * These cases run the real synthetic fixture over Jini's canonical in-memory ledger and host
 * authorizer - no fake persistence and no stubbed results. They prove three things at the
 * `SettingsRepoPort.findActiveDefinition` seam:
 *
 * - a cross-namespace alias cannot carry a read or write into another app's namespace;
 * - a secret definition is refused directly and as a same-namespace alias destination;
 * - a same-namespace alias still resolves and writes to its canonical target.
 *
 * Refusals are asserted both by typed error and by recorded call-through: no lookup in a
 * foreign namespace, no value access, save, delete or revision append may happen while the
 * boundary refuses. Ordinary absence stays a typed `null`, never an error.
 */
import type { InMemorySettingsRepo, SettingDefinitionRecord } from '@jini-ai/core/settings';
import { ForbiddenError } from '@jini-ai/core/settings';
import { describe, expect, it, vi } from 'vitest';
import { SettingsGrantRevokedError, SettingsNamespaceEscapeError, SettingsSecretDefinitionError } from '../core/index.js';
import { createFencedSettingsRepo } from '../core/fence.js';
import { createSettingsSession } from '../core/session.js';
import {
  createSyntheticSettingsFixture, SYNTHETIC_SETTINGS_DEFINITION, SYNTHETIC_SETTINGS_NAMESPACE,
  type SyntheticSettingsFixture,
} from '../testing/index.js';

const NOW = '2026-01-15T12:00:00.000Z';

/** The one ordinary platform definition the fixture seeds by default (workspaceId null, scopes 7). */
const BASE = SYNTHETIC_SETTINGS_DEFINITION;

/** A real, active platform definition in another app namespace - the alias's true destination. */
const FOREIGN_TARGET: SettingDefinitionRecord = {
  ...BASE, settingId: 'foreign-target', namespace: 'core.synthetic-other', key: 'target-key',
};

/** A one-hop alias that leaves the app namespace. */
const CROSS_NAMESPACE_ALIAS: SettingDefinitionRecord = {
  ...BASE, settingId: 'cross-alias', key: 'cross-alias-key', status: 'alias',
  aliasOfNamespace: 'core.synthetic-other', aliasOfKey: 'target-key',
};

/** A platform definition marked secret. */
const SECRET_DEFINITION: SettingDefinitionRecord = {
  ...BASE, settingId: 'secret-target', key: 'secret-key', secret: true,
};

/** A one-hop alias inside the app namespace that lands on the secret definition. */
const SECRET_ALIAS: SettingDefinitionRecord = {
  ...BASE, settingId: 'secret-alias', key: 'secret-alias-key', status: 'alias',
  aliasOfNamespace: SYNTHETIC_SETTINGS_NAMESPACE, aliasOfKey: 'secret-key',
};

/** A one-hop alias inside the app namespace that lands on the ordinary definition. */
const SAME_NAMESPACE_ALIAS: SettingDefinitionRecord = {
  ...BASE, settingId: 'same-alias', key: 'same-alias-key', status: 'alias',
  aliasOfNamespace: SYNTHETIC_SETTINGS_NAMESPACE, aliasOfKey: BASE.key,
};

/** Seeding and verification helpers a host would also use: public repo methods only. */
async function seedWorkspaceValue(fixture: SyntheticSettingsFixture, target: SettingDefinitionRecord, value: string): Promise<number> {
  const seq = await fixture.repo.appendRevision({
    entityKind: 'value',
    settingId: target.settingId,
    scope: 'workspace',
    workspaceId: fixture.scope.workspaceId,
    principalId: null,
    op: 'set',
    beforeJson: null,
    afterJson: value,
    defVersion: 1,
    actor: fixture.scope.actorId,
    originPluginId: null,
    changeSetId: null,
    createdAt: NOW,
  });
  await fixture.repo.saveWorkspaceValue({
    settingId: target.settingId,
    scope: 'workspace',
    workspaceId: fixture.scope.workspaceId,
    principalId: null,
    valueJson: value,
    state: 'set',
    defVersion: 1,
    seq,
    updatedBy: fixture.scope.actorId,
    updatedAt: NOW,
    originPluginId: null,
  });
  return seq;
}

/** Deep copy for before/after comparison: these rows and revisions are JSON records. */
function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Returns the refusal instead of throwing, so the exact typed error can be asserted. */
async function caught(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to be refused');
}

interface RepoCalls {
  readonly lookups: Array<{ namespace: string; key: string; workspaceId: string | null }>;
  valueReads: number;
  saves: number;
  deletes: number;
  revisionAppends: number;
}

/**
 * Records calls on the real repo while still calling through to it - never a fake result.
 * `restore` puts every original method back so later assertions observe the untouched ledger.
 */
function recordRepo(repo: InMemorySettingsRepo): { calls: RepoCalls; restore(): void } {
  const calls: RepoCalls = { lookups: [], valueReads: 0, saves: 0, deletes: 0, revisionAppends: 0 };
  const original = {
    findActiveDefinition: repo.findActiveDefinition,
    getGlobalValue: repo.getGlobalValue,
    getWorkspaceValue: repo.getWorkspaceValue,
    getUserValue: repo.getUserValue,
    saveGlobalValue: repo.saveGlobalValue,
    saveWorkspaceValue: repo.saveWorkspaceValue,
    saveUserValue: repo.saveUserValue,
    saveDefinition: repo.saveDefinition,
    deleteWorkspaceValue: repo.deleteWorkspaceValue,
    deleteUserValue: repo.deleteUserValue,
    appendRevision: repo.appendRevision,
  };
  repo.findActiveDefinition = async input => {
    calls.lookups.push({ namespace: input.namespace, key: input.key, workspaceId: input.workspaceId });
    return original.findActiveDefinition.call(repo, input);
  };
  repo.getGlobalValue = async settingId => {
    calls.valueReads += 1;
    return original.getGlobalValue.call(repo, settingId);
  };
  repo.getWorkspaceValue = async input => {
    calls.valueReads += 1;
    return original.getWorkspaceValue.call(repo, input);
  };
  repo.getUserValue = async input => {
    calls.valueReads += 1;
    return original.getUserValue.call(repo, input);
  };
  repo.saveGlobalValue = async record => {
    calls.saves += 1;
    return original.saveGlobalValue.call(repo, record);
  };
  repo.saveWorkspaceValue = async record => {
    calls.saves += 1;
    return original.saveWorkspaceValue.call(repo, record);
  };
  repo.saveUserValue = async record => {
    calls.saves += 1;
    return original.saveUserValue.call(repo, record);
  };
  repo.saveDefinition = async record => {
    calls.saves += 1;
    return original.saveDefinition.call(repo, record);
  };
  repo.deleteWorkspaceValue = async input => {
    calls.deletes += 1;
    return original.deleteWorkspaceValue.call(repo, input);
  };
  repo.deleteUserValue = async input => {
    calls.deletes += 1;
    return original.deleteUserValue.call(repo, input);
  };
  repo.appendRevision = async record => {
    calls.revisionAppends += 1;
    return original.appendRevision.call(repo, record);
  };
  return {
    calls,
    restore: () => {
      repo.findActiveDefinition = original.findActiveDefinition;
      repo.getGlobalValue = original.getGlobalValue;
      repo.getWorkspaceValue = original.getWorkspaceValue;
      repo.getUserValue = original.getUserValue;
      repo.saveGlobalValue = original.saveGlobalValue;
      repo.saveWorkspaceValue = original.saveWorkspaceValue;
      repo.saveUserValue = original.saveUserValue;
      repo.saveDefinition = original.saveDefinition;
      repo.deleteWorkspaceValue = original.deleteWorkspaceValue;
      repo.deleteUserValue = original.deleteUserValue;
      repo.appendRevision = original.appendRevision;
    },
  };
}

describe('synthetic settings definition fence', () => {
  it('keeps ordinary absence typed: a null effective value and an empty layer at revision zero', async () => {
    const fixture = createSyntheticSettingsFixture();
    await expect(fixture.client.readEffective({ key: 'missing' })).resolves.toBeNull();
    await expect(fixture.client.readLayer({ key: 'missing', scope: 'workspace' })).resolves.toEqual({
      scope: 'workspace',
      workspaceId: fixture.scope.workspaceId,
      memberId: null,
      state: null,
      value: null,
      revisionSeq: 0,
    });
  });

  it('resolves a same-namespace alias and writes through to the canonical target', async () => {
    const fixture = createSyntheticSettingsFixture({ definitions: [BASE, SAME_NAMESPACE_ALIAS] });
    const seq = await seedWorkspaceValue(fixture, BASE, 'seeded');

    await expect(fixture.client.readEffective({ key: SAME_NAMESPACE_ALIAS.key })).resolves.toEqual({
      value: 'seeded', sourceLayer: 'workspace', defVersion: 1,
    });
    await expect(fixture.client.readLayer({ key: SAME_NAMESPACE_ALIAS.key, scope: 'workspace' })).resolves.toMatchObject({
      scope: 'workspace', state: 'set', value: 'seeded', revisionSeq: seq,
    });

    const written = await fixture.client.set(
      { key: SAME_NAMESPACE_ALIAS.key, scope: 'workspace', value: 'written' },
      { expectedRevisionSeq: seq },
    );
    expect(written).toEqual({ value: 'written', revisionSeq: seq + 1 });
    expect(await fixture.repo.getWorkspaceValue({ workspaceId: fixture.scope.workspaceId, settingId: BASE.settingId }))
      .toMatchObject({ valueJson: 'written', seq: seq + 1 });
    // The alias marker itself owns no value row: the write landed on the canonical target.
    expect(await fixture.repo.getWorkspaceValue({ workspaceId: fixture.scope.workspaceId, settingId: SAME_NAMESPACE_ALIAS.settingId }))
      .toBeNull();
  });

  it('refuses namespace escape and secret definitions on every read and write path without a ledger effect', async () => {
    const fixture = createSyntheticSettingsFixture({
      definitions: [BASE, FOREIGN_TARGET, CROSS_NAMESPACE_ALIAS, SECRET_DEFINITION, SECRET_ALIAS],
    });
    const baseSeq = await seedWorkspaceValue(fixture, BASE, 'seeded');
    const foreignSeq = await seedWorkspaceValue(fixture, FOREIGN_TARGET, 'foreign-seeded');
    const secretSeq = await seedWorkspaceValue(fixture, SECRET_DEFINITION, 'secret-seeded');
    expect(await fixture.repo.findActiveDefinition({
      namespace: FOREIGN_TARGET.namespace, key: FOREIGN_TARGET.key, workspaceId: null,
    })).toMatchObject({ settingId: FOREIGN_TARGET.settingId, status: 'active' });

    const operations: ReadonlyArray<{ readonly name: string; run(key: string, expectedRevisionSeq: number): Promise<unknown> }> = [
      { name: 'readEffective', run: key => fixture.client.readEffective({ key }) },
      { name: 'readLayer', run: key => fixture.client.readLayer({ key, scope: 'workspace' }) },
      {
        name: 'set',
        run: (key, expectedRevisionSeq) => fixture.client.set({ key, scope: 'workspace', value: 'blocked' }, { expectedRevisionSeq }),
      },
      { name: 'clear', run: (key, expectedRevisionSeq) => fixture.client.clear({ key, scope: 'workspace' }, { expectedRevisionSeq }) },
    ];
    const scenarios = [
      {
        name: 'cross-namespace alias', key: CROSS_NAMESPACE_ALIAS.key, expectedRevisionSeq: foreignSeq,
        error: SettingsNamespaceEscapeError, code: 'SETTINGS_NAMESPACE_ESCAPE',
      },
      {
        name: 'direct secret', key: SECRET_DEFINITION.key, expectedRevisionSeq: secretSeq,
        error: SettingsSecretDefinitionError, code: 'SETTINGS_SECRET_DEFINITION',
      },
      {
        name: 'same-namespace alias to secret', key: SECRET_ALIAS.key, expectedRevisionSeq: secretSeq,
        error: SettingsSecretDefinitionError, code: 'SETTINGS_SECRET_DEFINITION',
      },
    ] as const;

    // Both refusal destinations keep a distinct seeded row and revision list; none may change.
    const protectedBefore = snapshot({
      foreignRow: await fixture.repo.getWorkspaceValue({ workspaceId: fixture.scope.workspaceId, settingId: FOREIGN_TARGET.settingId }),
      secretRow: await fixture.repo.getWorkspaceValue({ workspaceId: fixture.scope.workspaceId, settingId: SECRET_DEFINITION.settingId }),
      revisions: {
        base: await fixture.repo.listRevisions({ settingId: BASE.settingId }),
        foreign: await fixture.repo.listRevisions({ settingId: FOREIGN_TARGET.settingId }),
        secret: await fixture.repo.listRevisions({ settingId: SECRET_DEFINITION.settingId }),
      },
    });
    const maxSeqBefore = await fixture.repo.maxRevisionSeq();
    expect(maxSeqBefore).toBe(secretSeq);

    const recorder = recordRepo(fixture.repo);
    try {
      for (const scenario of scenarios) {
        for (const operation of operations) {
          const refused = await caught(operation.run(scenario.key, scenario.expectedRevisionSeq));
          expect(refused).toBeInstanceOf(scenario.error);
          expect((refused as { code?: string }).code).toBe(scenario.code);
        }
      }
    } finally {
      recorder.restore();
    }

    const { calls } = recorder;
    // Every lookup that reached the real repo stayed in the bound namespace, at the local
    // workspace or the platform partition; a foreign-namespace hop never reached it.
    expect(calls.lookups.length).toBeGreaterThan(0);
    expect(calls.lookups.every(lookup => lookup.namespace === SYNTHETIC_SETTINGS_NAMESPACE)).toBe(true);
    expect(calls.lookups.every(lookup => lookup.workspaceId === null || lookup.workspaceId === fixture.scope.workspaceId)).toBe(true);
    expect(calls.lookups.some(lookup => lookup.workspaceId === null)).toBe(true);
    expect(calls.lookups.some(lookup => lookup.workspaceId === fixture.scope.workspaceId)).toBe(true);
    // A refused operation never read a value, saved or deleted a row, or appended a revision.
    expect(calls.valueReads).toBe(0);
    expect(calls.saves).toBe(0);
    expect(calls.deletes).toBe(0);
    expect(calls.revisionAppends).toBe(0);

    // After restore, the public rows and revisions are exactly the seeded ones.
    expect(await fixture.repo.getWorkspaceValue({ workspaceId: fixture.scope.workspaceId, settingId: BASE.settingId }))
      .toMatchObject({ valueJson: 'seeded', seq: baseSeq });
    expect(await fixture.repo.listRevisions({ settingId: BASE.settingId })).toHaveLength(1);
    expect(snapshot({
      foreignRow: await fixture.repo.getWorkspaceValue({ workspaceId: fixture.scope.workspaceId, settingId: FOREIGN_TARGET.settingId }),
      secretRow: await fixture.repo.getWorkspaceValue({ workspaceId: fixture.scope.workspaceId, settingId: SECRET_DEFINITION.settingId }),
      revisions: {
        base: await fixture.repo.listRevisions({ settingId: BASE.settingId }),
        foreign: await fixture.repo.listRevisions({ settingId: FOREIGN_TARGET.settingId }),
        secret: await fixture.repo.listRevisions({ settingId: SECRET_DEFINITION.settingId }),
      },
    })).toEqual(protectedBefore);
    expect(await fixture.repo.maxRevisionSeq()).toBe(maxSeqBefore);
  });

  it('refuses a definition lookup that resumes after the session is revoked', async () => {
    const fixture = createSyntheticSettingsFixture({ definitions: [BASE] });
    const session = createSettingsSession();
    const partitionKey = 'synthetic-app|preview';
    const epoch = session.epoch({ partitionKey });
    let entered!: () => void;
    const parked = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    const resumed = new Promise<void>(resolve => { release = resolve; });
    const original = fixture.repo.findActiveDefinition;
    fixture.repo.findActiveDefinition = async input => {
      entered();
      await resumed;
      return original.call(fixture.repo, input);
    };
    try {
      const fenced = createFencedSettingsRepo({
        repo: fixture.repo,
        namespace: SYNTHETIC_SETTINGS_NAMESPACE,
        assertCurrent: () => {
          if (session.isRevoked({ partitionKey }) || session.epoch({ partitionKey }) !== epoch) {
            throw new SettingsGrantRevokedError();
          }
        },
      });
      const lookup = fenced.findActiveDefinition({
        namespace: SYNTHETIC_SETTINGS_NAMESPACE, key: BASE.key, workspaceId: null,
      });
      await parked;
      session.revoke({ partitionKey });
      const refused = expect(lookup).rejects.toBeInstanceOf(SettingsGrantRevokedError);
      release();
      await refused;
    } finally {
      fixture.repo.findActiveDefinition = original;
    }
  });

  // This proves refusal before any save: the revoked host denies the parked authorization, so
  // nothing is written. It does not prove rollback of a write that already reached the ledger.
  it('refuses a parked write when the grant is revoked during authorization, leaving value and ledger unchanged', async () => {
    const fixture = createSyntheticSettingsFixture({ definitions: [BASE] });
    const seq = await seedWorkspaceValue(fixture, BASE, 'seeded');
    const hold = fixture.host.holdNextAuthorization();
    const write = fixture.client.set(
      { key: BASE.key, scope: 'workspace', value: 'parked' },
      { expectedRevisionSeq: seq },
    );
    await hold.entered;
    const refused = expect(write).rejects.toBeInstanceOf(ForbiddenError);
    fixture.revoke();
    hold.release();
    await refused;

    expect(await fixture.repo.getWorkspaceValue({ workspaceId: fixture.scope.workspaceId, settingId: BASE.settingId }))
      .toMatchObject({ valueJson: 'seeded', seq });
    expect(await fixture.repo.listRevisions({ settingId: BASE.settingId })).toHaveLength(1);
    expect(await fixture.repo.maxRevisionSeq()).toBe(seq);
  });
});

describe('settings session grant epochs', () => {
  it('keeps an epoch captured while revoked stale after the re-grant and preserves the cursor', () => {
    const session = createSettingsSession();
    const partitionKey = 'synthetic-partition';
    session.saveCursor({ partitionKey, seq: 7 });
    session.revoke({ partitionKey });
    const capturedWhileRevoked = session.epoch({ partitionKey });
    expect(session.isRevoked({ partitionKey })).toBe(true);
    session.grant({ partitionKey });
    expect(session.isRevoked({ partitionKey })).toBe(false);
    expect(session.epoch({ partitionKey })).not.toBe(capturedWhileRevoked);
    expect(session.cursor({ partitionKey })).toBe(7);
  });
});


it('reports unavailable policy separately from a generation change', async () => {
  const fixture = createSyntheticSettingsFixture();
  const failure = Object.assign(new Error('private policy details'), { code: 'EIO' });
  const generation = vi.spyOn(fixture.host.policy, 'generation').mockImplementation(() => { throw failure; });
  try {
    for (const run of [
      () => fixture.client.readLayer({ key: BASE.key, scope: 'workspace' }),
      () => fixture.client.reconnect(),
    ]) {
      const error = await caught(run());
      expect(error).toMatchObject({
        code: 'SETTINGS_POLICY_UNAVAILABLE',
        message: 'The host settings policy could not be checked. Try again.',
      });
      expect((error as Error).cause).toEqual({ label: 'Error', code: 'EIO' });
    }
  } finally {
    generation.mockRestore();
  }
});
