/**
 *
 * Caller integrity constraints:
 * - A digest-only preview downloads and reports SHA-256 without installing. Hashing those bytes
 *   does not establish provenance; the host must make that distinction visible to the operator.
 * - An install requires an independent digest pin, signed release evidence, or an explicit
 *   trust-on-first-use decision.
 * - The CLI composes shared download/extraction operations; digest verification, expansion bounds,
 *   path containment and tenant isolation belong in those operations rather than a CLI-only guard.
 * @file The one composition step that turns "here is an address" into "the plugin is on this
 * machine": {@link fetchAgentPluginArchive} -> `installAgentPlugin`.
 *
 * It adds no extraction, path, or
 * manifest logic of its own — every one of those guarantees still comes from `install.ts`, reached
 * with bytes instead of a URL.
 *
 * ---------------------------------------------------------------------------
 * Why integrity is a tagged union and not an optional string
 * ---------------------------------------------------------------------------
 * `installAgentPlugin` requires `expectedSha256` and refuses to extract unverified bytes. That is
 * its central security property. A download flow has an obvious temptation: hash whatever arrived
 * and pass that in — which type-checks, always "passes", and silently converts digest verification
 * into a no-op.
 *
 * So the choice is made explicit and greppable instead of implied by an absent argument:
 * `{ kind: "pinned", sha256 }` verifies against a digest the caller obtained out-of-band (a
 * registry's own metadata, a release note, a prior `--print-digest` run), and
 * `{ kind: "trust-on-first-use" }` states in the call site itself that this install trusts the
 * transport and the host, nothing more. Both reach the identical `installAgentPlugin` call; the
 * difference is whether the digest came from somewhere other than the bytes. A signed release
 * also binds the digest to the publisher, plugin name, version and minimum age.
 */

import { AgentPluginInstallError } from "../core/install-errors.js";
import { fetchAgentPluginArchive, type FetchAgentPluginArchiveOptional } from "./fetch-archive.js";
import { createInstallModule } from "./install.js";
import type { AgentPluginLifecyclePorts } from "./ports.js";
import type { AgentPluginArchiveReaderPort, InstalledAgentPlugin, AgentPluginLayout } from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

/**
 * See this module's header for why this is a union rather than an optional `expectedSha256`.
 */
export type AgentPluginIntegrity =
  | {
      readonly kind: "pinned";

      readonly sha256: string;
    }
  | { readonly kind: "trust-on-first-use" }
  | {
      readonly kind: "signed-release";
      readonly entry: { readonly name: string; readonly version: string };
      /** Publisher, checksum and release-age check bound by the host, for example to
       * `admitSignedPluginRelease` from `@jini-ai/registry` with this same entry. */
      readonly admit: AgentPluginReleaseAdmitter;
    };

export type AgentPluginReleaseAdmitter = (
  required: { readonly archive: Uint8Array },
  optional: { readonly nowMs: number },
) =>
  | { readonly admitted: true; readonly sha256: string; readonly publisherIdentity: string }
  | { readonly admitted: false; readonly reason: string };

/**
 * Lowercase hex SHA-256 obtained OUT-OF-BAND — never computed from the downloaded bytes.
 */
export interface InstallAgentPluginFromUrlRequired {
  readonly url: string;
  readonly integrity: AgentPluginIntegrity;

  readonly layout: AgentPluginLayout;
  readonly workspaceId: string;
  readonly archiveReader: AgentPluginArchiveReaderPort;
}

/**
 * The instance-level layout. Passed straight through to `installAgentPlugin`, which is the only
 * thing that may call `forWorkspace` — see its own SECURITY note.
 */
export interface InstallAgentPluginFromUrlOptional {

  readonly fetch?: (FetchAgentPluginArchiveOptional) | undefined;
}

/**
 * Defaults to {@link yauzlAgentPluginArchiveReader} — the only real reader in the tree.
 */
export interface InstalledAgentPluginFromUrl {
  readonly installed: InstalledAgentPlugin;

  readonly resolvedUrl: string;

  readonly sha256: string;

  readonly digestWasPinned: boolean;

  /** Present when the release's archive and staged manifest passed publisher verification. */
  readonly publisherIdentity?: string;
}

export function createInstallFromUrlModule(ports: AgentPluginLifecyclePorts, _optional: Record<string, never> = {}) {
const { installAgentPlugin } = createInstallModule(ports);
/**
 * The URL the bytes actually came from, after redirects.
 *
 * Echoed so a `trust-on-first-use` caller can print the digest to pin on the next install.
 *
 * True for a verified pin or signed release, false for trust-on-first-use.
 * Callers surface this so an unpinned install is never mistaken for a verified one.
 *
 * Downloads a plugin archive and installs it into this workspace's own on-disk package store.
 *
 * @throws {AgentPluginFetchError} For a download failure — bad URL, HTTP error, oversized body.
 * @throws {AgentPluginInstallError} For everything after the bytes arrive — digest mismatch,
 * hostile archive, invalid manifest. Both are thrown unchanged, so a caller can branch on `code`.
 * @complexity O(b) in archive bytes; extraction cost is bounded by `install.ts`'s own `LIMITS`.
 *
 * For "pinned", this is the caller's out-of-band digest and `installAgentPlugin` genuinely
 * verifies it. For "trust-on-first-use", it is the digest of the download itself, so that check
 * is a tautology — which is exactly what the union's name says out loud at the call site.
 */
async function installAgentPluginFromUrl(
  required: InstallAgentPluginFromUrlRequired,
  optional: InstallAgentPluginFromUrlOptional = {},
): Promise<InstalledAgentPluginFromUrl> {
  const { archive, sha256, resolvedUrl } = await fetchAgentPluginArchive({ url: required.url, fetch: ports.fetch, outboundGuard: ports.outboundGuard }, optional.fetch);

  const { archiveReader, layout, workspaceId, integrity } = required;
  const input = { archive, archiveReader, layout, workspaceId };
  // Signed releases require publisher and manifest checks in addition to the archive pin.
  if (integrity.kind === "signed-release") {
    const { installed, publisherIdentity } = await installSignedRelease({ input, integrity });
    return { installed, resolvedUrl, sha256, digestWasPinned: true, publisherIdentity };
  }

  const expectedSha256 = integrity.kind === "pinned" ? integrity.sha256 : sha256;
  const installed = await installAgentPlugin({ ...input, expectedSha256 });

  return { installed, resolvedUrl, sha256, digestWasPinned: required.integrity.kind === "pinned" };
}

async function installSignedRelease({ input, integrity }: {
  input: Omit<Parameters<typeof installAgentPlugin>[0], "expectedSha256">;
  integrity: Extract<AgentPluginIntegrity, { kind: "signed-release" }>;
}) {
  const admission = integrity.admit({ archive: input.archive }, { nowMs: ports.clock.nowMs() });
  // Refuse before extraction when the archive or publisher evidence does not match.
  if (!admission.admitted) {
    throw new AgentPluginInstallError({
      code: "SIGNED_RELEASE_REFUSED",
      message: `Signed release admission failed (${admission.reason}).`,
    });
  }
  const { name, version } = integrity.entry;
  const installed = await installAgentPlugin({ ...input, expectedSha256: admission.sha256 }, {
    publishGuard: async ({ plugin, publish }) => {
      // Bind the verified registry identity to the package the installer is about to publish.
      if (plugin.id !== name || plugin.version !== version) {
        throw new AgentPluginInstallError({
          code: "SIGNED_RELEASE_REFUSED",
          message: "The package ID or version differs from the signed release.",
        });
      }
      return publish();
    },
  });
  return { installed, publisherIdentity: admission.publisherIdentity };
}

return { installAgentPluginFromUrl };
}
