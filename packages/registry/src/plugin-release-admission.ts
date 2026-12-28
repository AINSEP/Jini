import { createHash } from 'node:crypto';
import type { RegistryEntry } from '@jini-ai/protocol';
import { verifyRegistryEntrySignatures, type GithubOidcTrustRoot } from './trust.js';

export interface PluginReleaseObservation {
  name: string;
  version: string;
  sha256: string;
  firstSeenAtMs: number;
}

export interface PluginReleaseAdmissionPolicy {
  /** Identity authorized by the host for this plugin name. */
  publisherIdentity: string;
  trustRoot: Omit<GithubOidcTrustRoot, 'allowedIdentities'>;
  minimumAgeMs: number;
}

export type PluginReleaseAdmission =
  | { admitted: true; sha256: string; publisherIdentity: string }
  | { admitted: false; reason: 'checksum' | 'publisher' | 'release-age' };

/**
 * Check a concrete release before handing its bytes and pinned SHA-256 to an installer.
 * The observation must come from a host-controlled source keyed by plugin, version, and
 * archive checksum. Publisher-provided timestamps are unsuitable for release age.
 * @returns An admission decision bound to the exact archive bytes.
 * @complexity O(b + s) in archive bytes and the signature verification work.
 */
export function admitSignedPluginRelease({
  entry, archive, observation, policy,
}: {
  entry: RegistryEntry;
  archive: Uint8Array;
  observation?: PluginReleaseObservation;
  policy: PluginReleaseAdmissionPolicy;
}, { nowMs = Date.now() }: { nowMs?: number } = {}): PluginReleaseAdmission {
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const integrity = entry.integrity ?? entry.dist?.integrity;
  // Verify the archive itself. A signed manifest digest alone cannot pin the installed bytes.
  if (integrity?.toLowerCase() !== sha256) return { admitted: false, reason: 'checksum' };

  // Use the archive digest as the signing payload even when a manifest digest is also present.
  const verification = verifyRegistryEntrySignatures({ entry: { ...entry, integrity } }, {
    trustRoot: { githubOidc: { ...policy.trustRoot, allowedIdentities: [policy.publisherIdentity] } },
  });
  if (!verification.verified) return { admitted: false, reason: 'publisher' };

  // An observation for any other name, version, or digest cannot establish this release's age.
  if (!observation || observation.name !== entry.name || observation.version !== entry.version || observation.sha256 !== sha256) {
    return { admitted: false, reason: 'release-age' };
  }
  if (!isMatureRelease({ observation, nowMs, minimumAgeMs: policy.minimumAgeMs })) {
    // Apply the waiting period only after the evidence has been matched to the signed archive.
    return { admitted: false, reason: 'release-age' };
  }
  return { admitted: true, sha256, publisherIdentity: policy.publisherIdentity };
}

function isMatureRelease({ observation, nowMs, minimumAgeMs }: {
  observation: PluginReleaseObservation;
  nowMs: number;
  minimumAgeMs: number;
}): boolean {
  const ageMs = nowMs - observation.firstSeenAtMs;
  // Reject invalid and future observations even when a host chooses a zero waiting period.
  return Number.isFinite(ageMs) && Number.isSafeInteger(minimumAgeMs) && minimumAgeMs >= 0 && ageMs >= minimumAgeMs;
}
