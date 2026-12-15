/**
 * Short display form of an agent CLI's `--version` output. Detection keeps the raw first line (it
 * keys launch fingerprints and version-gated argv), while a picker row has room for one token:
 * Hermes reports "Hermes Agent vgit.64a0dbb (2026.9.24) · stable · local 64a0dbbceddb".
 */

/** A dotted numeric release, optionally `v`-prefixed and with a pre-release/build suffix: 1.2.3, 2026.9.24, v0.4.0-beta.2. */
const DOTTED_RELEASE = /(?<![\w.])v?(\d+(?:\.\d+)+(?:[-+][0-9A-Za-z][0-9A-Za-z.-]*)?)(?!\w)/;
/** A git-describe style build with no release number: vgit.64a0dbb, git-1a2b3c4. */
const GIT_BUILD = /(?<![\w.])(v?git[.-][0-9a-f]{6,})(?!\w)/i;

/**
 * The release token of a CLI's version line: the first dotted release, else a git build tag, else the
 * trimmed first line unchanged (a display can still ellipsize it). Idempotent, so a host that already
 * normalized can be normalized again.
 * @complexity O(n) in the line length.
 * @example shortAgentVersion({ raw: 'claude 2.1.0 (Claude Code)' }) // '2.1.0'
 * @example shortAgentVersion({ raw: 'Hermes Agent vgit.64a0dbb (2026.9.24) · stable' }) // '2026.9.24'
 */
export function shortAgentVersion({ raw }: { raw: string }, _optional: Record<string, never> = {}): string {
  const line = raw.trim().split('\n')[0]!.trim();
  return DOTTED_RELEASE.exec(line)?.[1] ?? GIT_BUILD.exec(line)?.[1] ?? line;
}
