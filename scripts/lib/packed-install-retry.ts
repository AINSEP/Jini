import { allowsMissingPackedPeer, type PackedInstallManifest } from './packed-install-policy.js';

export type ProbeFailure = { subpath: string; code: string; peer?: string; specifier?: string; present?: boolean; mode: string };
export type PackedProbeRetry = { peers: string[]; subpaths: string[] };

function retryPeers(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string }, _optional = {},
): string[] {
  // ESM only reports the first absent import, so install the other peers declared for this same entry too.
  return Object.keys(manifest.jini?.optionalPeers ?? {}).filter(peer => allowsMissingPackedPeer({ manifest, subpath, peer })).sort();
}

export function planPackedProbeRetries(
  { manifest, failures }: { manifest: PackedInstallManifest; failures: readonly ProbeFailure[] }, _optional = {},
): { failed: ProbeFailure[]; retries: PackedProbeRetry[] } {
  const failed: ProbeFailure[] = [];
  const groups = new Map<string, PackedProbeRetry>();
  for (const failure of failures) {
    const { subpath, peer, present } = failure;
    if (!peer || !allowsMissingPackedPeer({ manifest, subpath, peer, present: present === true })) {
      failed.push(failure);
      continue;
    }
    const peers = retryPeers({ manifest, subpath });
    const ranges = manifest.jini?.optionalPeerRanges?.[subpath];
    const key = JSON.stringify(peers.map(name => [name, ranges?.[name] ?? manifest.peerDependencies?.[name]]));
    // Reuse a consumer only for identical peer sets, not across unrelated opt-ins.
    // Different declared ranges also require separate consumers, even when the peer names match.
    const group = groups.get(key) ?? { peers, subpaths: [] };
    if (!group.subpaths.includes(subpath)) group.subpaths.push(subpath);
    groups.set(key, group);
  }
  return { failed, retries: [...groups.values()] };
}

export function verifyPackedProbe(
  { manifest, failures, retry }: {
    manifest: PackedInstallManifest; failures: readonly ProbeFailure[]; retry: (group: PackedProbeRetry) => ProbeFailure[];
  }, _optional = {},
): ProbeFailure[] {
  const { failed, retries } = planPackedProbeRetries({ manifest, failures });
  // The second probe must pass outright. Another missing peer is not a reason to waive it.
  return [...failed, ...retries.flatMap(retry)];
}
