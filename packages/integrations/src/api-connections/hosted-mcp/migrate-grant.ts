import type { OAuthHttpPorts } from '@jini-ai/core/contracts/oauth';
import { verifyLegacyIssuance } from './legacy-issuance-discovery.js';
import type { SealedSecret } from '@jini-ai/core/contracts/vault';
import { grantStorageError } from './oauth-row-writes.js';
import {
  matchesIssuance, matchesLegacyIssuance, type GrantCutover, type GrantFence, type GrantKey, type GrantVersion,
  type IssuanceSource, type IssuanceV2,
} from '../issuance.js';

export interface GrantMigrationDeps {
  source: IssuanceSource;
  store: GrantFence;
  /**
   * The host's guarded OAuth transport, required when the source supplies legacy dynamic evidence.
   * Legacy static evidence requires the same transport.
   */
  discovery?: OAuthHttpPorts;
  /** The MCP server URL for this grant, used for discovery only when issuance omitted resource. */
  discoveryUrl?: string;
  /** Trusted OAuth issuer for this grant, used only when both resource and discoveryUrl are absent. */
  configuredIssuer?: string;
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
    if (current.kind === 'unavailable') throw grantStorageError();
    // In-flight, blocked, corrupt and empty grants require reconnection or host reconciliation.
    if (current.kind !== 'sealed' || current.state !== 'usable') return 'reauthorize';
    const prior = { ...current.revision, sealedOAuth: current.envelope };
    // A v2 discriminator never permits fallback to v1 evidence, even if authentication fails.
    if (current.schema === 2) {
      return matchesIssuance(await deps.openCurrent(key, prior), key) ? 'current' : 'reauthorize';
    }
    const issuance = await resolveIssuance(key, prior, deps);
    // Missing or contradictory evidence must durably prevent a later attempt from guessing.
    if (!matchesIssuance(issuance, key)) {
      return await store.replace(key, epoch, current, { blocked: true }) ? 'reauthorize' : 'conflict';
    }
    const sealedOAuth = await deps.reseal(prior, issuance);
    return await store.replace(key, epoch, current, { sealedOAuth, schema: 2 }) ? 'migrated' : 'conflict';
  });
}

async function resolveIssuance(key: GrantKey, prior: GrantVersion, deps: GrantMigrationDeps): Promise<IssuanceV2 | null> {
  const evidence = await deps.source.verified(key, prior);
  // Complete issuance bypasses discovery. The legacy marker is reserved for the result of cutover.
  if (matchesIssuance(evidence, key) && evidence.registration.kind !== 'legacy-verified') return evidence;
  // Only authenticated legacy dynamic evidence can justify a metadata lookup.
  // For pre-registered clients, require authenticated legacy static evidence instead.
  if (!matchesLegacyIssuance(evidence, key) || !deps.discovery) return null;
  return verifyLegacyIssuance(evidence, deps.discovery, deps.discoveryUrl, deps.configuredIssuer);
}
