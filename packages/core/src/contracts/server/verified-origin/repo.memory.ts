import type { OriginSettingRepoPort } from "./ports.js";
import { createVerifiedOrigin, type VerifiedOrigin } from "./types.js";

export interface OriginSettingSeed {
  workspaceId: string;
  origin: VerifiedOrigin;

  /** Exact-match hosts trusted for cross-origin redirects; independent of third-party egress. */
  redirectAllowlist?: string[];

  /** Exact-match hosts trusted for third-party egress; redirect permission alone does not grant it. */
  egressAllowlist?: string[];
}

/** Seeded read adapter that returns copies of origins and lists to protect stored trust.
 * Reads are O(1) for an origin, O(k) for an allowlist; construction is O(total seed host bytes).
 * @example new InMemoryOriginSettingRepo({ seeds: [{ workspaceId, origin }] });
 */
export class InMemoryOriginSettingRepo implements OriginSettingRepoPort {
  private readonly settings: Map<string, { origin: VerifiedOrigin; redirectAllowlist: string[]; egressAllowlist: string[] }>;

  constructor({ seeds }: { seeds: readonly OriginSettingSeed[] }) {
    this.settings = new Map();

    for (const seed of seeds) {
      this.settings.set(seed.workspaceId, {
        origin: createVerifiedOrigin(seed.origin),
        redirectAllowlist: normalizeHostList(seed.redirectAllowlist),
        egressAllowlist: normalizeHostList(seed.egressAllowlist),
      });
    }
  }

  async findByWorkspaceId({ workspaceId }: { workspaceId: string }): Promise<VerifiedOrigin | null> {
    const origin = this.settings.get(workspaceId)?.origin;
    return origin ? { ...origin } : null;
  }

  async findRedirectAllowlist({ workspaceId }: { workspaceId: string }): Promise<string[]> {
    return [...(this.settings.get(workspaceId)?.redirectAllowlist ?? [])];
  }

  async findEgressAllowlist({ workspaceId }: { workspaceId: string }): Promise<string[]> {
    return [...(this.settings.get(workspaceId)?.egressAllowlist ?? [])];
  }
}

function normalizeHostList(hosts: string[] | undefined): string[] {
  return (hosts ?? []).map((host) => host.trim().toLowerCase());
}
