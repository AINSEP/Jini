/**
 * @file Reserved destination path checks for the canonical host, shared by redirect reads and writes.
 *
 * Use the origin normalizer for host comparison because the redirect oracle accepts equivalent
 * host spellings. This check narrows the oracle's decision: the caller checks the destination
 * first, then this helper reserves the site's admin paths across schemes and ports.
 *
 * On reads, check the final location after interpolation because a placeholder can resolve to a
 * reserved path. On writes, check the absolute target once the oracle has approved it.
 */
import {
  isSameOrigin,
  normalizeOriginCandidate,
  type VerifiedOrigin,
  checkSitePathname,
  type SitePathCheck,
} from "@jini-ai/core/contracts/server/verified-origin";

/** {@link checkSameOriginDestination}'s verdict — every arm but `ok` is a refusal. */
export type SameOriginDestinationCheck = SitePathCheck | { kind: "unparseable" };

/**
 * Checks reserved paths on the canonical host regardless of the target scheme and port.
 * An unparseable candidate is refused and a different host is left to the redirect oracle.
 * @complexity O(n) in the candidate length.
 */
export function checkSameOriginDestination(
  { candidate, canonical, reservedSegments }: { candidate: string; canonical: VerifiedOrigin; reservedSegments: ReadonlySet<string> },
  _optional: Record<string, never> = {},
): SameOriginDestinationCheck {
  const target = normalizeOriginCandidate({ rawUrl: candidate });
  if (target === null) return { kind: "unparseable" };
  // Reuse canonical hostname normalization while comparing only the host.
  if (!isSameOrigin({ target, canonical: { ...canonical, scheme: target.scheme, port: target.port } })) return { kind: "ok" };
  // Cannot throw: normalizeOriginCandidate just parsed this exact string with the same no-base
  // `new URL()`, so re-parsing it here to hand checkSitePathname a real URL cannot fail differently.
  return checkSitePathname({ url: new URL(candidate), reservedSegments }, {});
}
