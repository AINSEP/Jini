import type { SealedSecret } from '@jini-ai/core/contracts/vault';
import {
  matchesIssuance, type GrantCutover, type GrantFence, type GrantKey, type GrantVersion,
  type IssuanceSource, type IssuanceV2,
} from '../issuance.js';

export interface GrantMigrationDeps {
  source: IssuanceSource;
  store: GrantFence;
  /** Authenticate the v2 envelope with the exact grant identity. Return null for invalid data. */
  openCurrent(key: GrantKey, prior: GrantVersion): Promise<unknown>;
  /** Seal authenticated issuance with the existing grant payload and v2 purpose and identity. */
  reseal(prior: GrantVersion, issuance: IssuanceV2): Promise<SealedSecret>;
}

/** Migrate a single grant after the host has enabled the fenced writer for that grant. */
export function migrateGrant(key: GrantKey, deps: GrantMigrationDeps): Promise<GrantCutover> {
  const { store } = deps;
  return store.exclusive(key, async epoch => {
    const current = await store.read(key);
    // A transient failure cannot establish absence or justify an irreversible blocked state.
    if (current.kind === 'unavailable') throw new Error('Hosted OAuth grant storage is unavailable.', { cause: current.cause });
    // In-flight, blocked, corrupt and empty grants require reconnection or host reconciliation.
    if (current.kind !== 'sealed' || current.state !== 'usable') return 'reauthorize';
    const prior = { ...current.revision, sealedOAuth: current.envelope };
    // A v2 discriminator never permits fallback to v1 evidence, even if authentication fails.
    if (current.schema === 2) {
      return matchesIssuance(await deps.openCurrent(key, prior), key) ? 'current' : 'reauthorize';
    }
    const issuance = await deps.source.verified(key, prior);
    // Missing or contradictory evidence must durably prevent a later attempt from guessing.
    if (!matchesIssuance(issuance, key)) {
      return await store.replace(key, epoch, current, { blocked: true }) ? 'reauthorize' : 'conflict';
    }
    const sealedOAuth = await deps.reseal(prior, issuance);
    return await store.replace(key, epoch, current, { sealedOAuth, schema: 2 }) ? 'migrated' : 'conflict';
  });
}
