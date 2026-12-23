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
 * Whether `candidate` is both on `canonical`'s host, regardless of scheme and port, AND lands on the
 * admin application's own URL space. A different host (by construction, out of this rule's business,
 * left to the redirect oracle) and an ordinary same-host path both answer `{ kind: "ok" }` — the
 * distinction does not matter to a caller that only wants to know "must this be refused".
 *
 * @param required.candidate - The candidate URL string to classify (already oracle-approved by the caller).
 * @param required.canonical - The workspace's verified canonical origin.
 * @returns `{ kind: "unparseable" }` if `candidate` fails the oracle's own normalizer (including a
 * non-empty userinfo component — fail closed rather than guessing which host it means); otherwise
 * `{ kind: "ok" }` for a different host or ordinary same-host content, or the
 * `checkSitePathname` refusal arm naming why a same-host candidate is reserved.
 * @param required.reservedSegments - Host-owned, case-folded first path segments.
 * @complexity O(n) in the candidate length.
 * @example checkSameOriginDestination({ candidate: "https://site.example/blog", canonical, reservedSegments }, {});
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
