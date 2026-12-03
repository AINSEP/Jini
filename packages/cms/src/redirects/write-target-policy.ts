import {
  checkSiteRelativeTarget,
  hasForbiddenRawUrlCharacter,
  type RedirectTargetContext,
  type SiteRelativeTargetCheck,
} from "@jini-ai/core/contracts/server/verified-origin";
import { isReferrerAliasLocation } from "./referrer-alias.js";
import { checkSameOriginDestination } from "./reserved-destination.js";
import type { RedirectTargetOracle } from "./target-gate.js";
import { RedirectTargetNotAllowedError, RedirectValidationError } from "./types.js";

export function isAbsoluteOrProtocolRelative(target: string): boolean {
  return target.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(target);
}

/**
 * Why a site-relative target was refused, phrased for the operator or agent that wrote it.
 *
 * Split out of {@link assertTargetAllowed} so the refusal wording lives next to the verdict union
 * it exhausts — a new arm in `SiteRelativeTargetCheck` becomes a type error here rather than a
 * silently generic message.
 *
 * @param check - The verdict from `checkSiteRelativeTarget`, or from `checkSameOriginDestination`
 * when `assertTargetAllowed` phrases the absolute same-origin verdict (t91 B1, 2026-09-16) — its
 * arms are a subset of this parameter's, so no separate phrasing function is needed.
 * @returns The reason clause, or `null` when the target is allowed.
 * @complexity O(1).
 */
function siteRelativeRefusalReason(check: SiteRelativeTargetCheck): string | null {
  switch (check.kind) {
    case "ok":
      return null;
    case "reserved":
      return `it resolves to '/${check.surface}', which serves the authenticated admin application rather than this site's public pages`;
    case "off-origin":
      return "it looks site-relative but resolves to a different host (a URL parser reads '\\' as '/')";
    case "unparseable":
      return "it is not a parseable URL path";
    case "malformed-encoding":
      return "it contains a malformed percent-encoding";
    case "disallowed-character":
      return "it contains, or decodes to, a backslash or a control character";
  }
}

/** Refuse source patterns whose decoded first segment belongs to a host route.
 * Uses the same decoding and case folding as the target gate; wildcard tails remain patterns.
 * @throws RedirectValidationError before any write. @complexity O(n) in the pattern length.
 */
export function assertRedirectSourceAllowed(
  { fromPattern, reservedSegments }: { fromPattern: string; reservedSegments: ReadonlySet<string> },
  _optional: Record<string, never> = {},
): void {
  const verdict = checkSiteRelativeTarget({ raw: fromPattern, reservedSegments }, {});
  if (verdict.kind === "reserved") {
    throw new RedirectValidationError(`fromPattern '${fromPattern}' is reserved for the '${verdict.surface}' surface`);
  }
}

/**
 * The site-relative half of the write gate: routing's structural + reserved-path verdict, then the
 * redirect oracle's own raw-character rule. The read path hands a relative location to that oracle
 * by concatenation, so a target it refuses (a raw backslash, any whitespace) would be stored and
 * never fire; refusing it here keeps write and read agreeing. Checked SECOND so the more specific
 * routing reasons (off-origin, control character, reserved) keep their own wording — a bare
 * backslash target is `ok` to `checkSiteRelativeTarget` (on this site, `\` really does resolve to
 * `/`), so only this second check ever refuses it (t91 B2, 2026-09-16). Last, the exact target
 * `back`, which Express serves as the visitor's `Referer` instead of a path (see
 * `./referrer-alias.ts`; t91 review F1, 2026-09-16).
 *
 * Exported as THE check for any caller-chosen, site-relative `Location` (t91 open-redirect fix,
 * 2026-09-16): `routes/site/store.ts`'s `returnTo` had its own `startsWith("/") && !startsWith("//")`
 * copy, which `/\evil.example` walks straight through. A caller that needs a path-absolute value
 * still checks `startsWith("/")` itself — this function also accepts relative references (`new`,
 * `?x`), which stay on-site but resolve against the current URL.
 *
 * @param required.target - The untrusted reference exactly as received, before any `new URL()` parse. Anything
 * that is not site-relative (an absolute or protocol-relative URL, `javascript:`) is refused too.
 * @returns The reason clause, or `null` when the target is allowed.
 * @complexity O(n) in the target length.
 * @example siteRelativeTargetReason({ target: "/products", reservedSegments }, {}); // => null
 * @example siteRelativeTargetReason({ target: "/\\evil.example", reservedSegments }, {}) !== null; // => true
 */
export function siteRelativeTargetReason(
  { target, reservedSegments }: { target: string; reservedSegments: ReadonlySet<string> },
  _optional: Record<string, never> = {},
): string | null {
  const reason = siteRelativeRefusalReason(checkSiteRelativeTarget({ raw: target, reservedSegments }, {}));
  if (reason !== null) return reason;
  if (hasForbiddenRawUrlCharacter({ raw: target })) {
    return "it contains a backslash or whitespace, which the redirect origin check refuses (write a space as '%20')";
  }
  if (isReferrerAliasLocation({ location: target }, {})) {
    return "it is 'back', which the server replaces with the visitor's Referer header (a redirect to whatever page linked here)";
  }
  return null;
}

/**
 * The write-path target gate (REQ-08), in two halves that close the SAME hole from opposite sides.
 *
 * An ABSOLUTE or protocol-relative target names a host, so the question is "is that host allowed"
 * and `OriginRegistryPort` answers it. A SITE-RELATIVE target names no host, so the origin
 * allowlist has nothing to say about it — and that used to mean it was not checked at all, which
 * left the admin application's own URL space (`/admin`, `/api/...`, served by this same Express
 * app) usable as a redirect destination from a public-site rule, including through the
 * agent-callable `redirects_create`. `checkSiteRelativeTarget` is the second half; it is the same
 * rule `site-inspection`'s `published_page_fetch` applies to a caller-supplied site path, shared
 * from `platform/routing/reserved-paths.ts` rather than restated here.
 *
 * Note for a workspace that predates this gate: a stored rule whose target is now refused can
 * still be turned off with `tombstoneRedirect` (which only flips `status` and never re-validates
 * the target) or with an `updateRedirect` that changes nothing but `status -> disabled` (see
 * `isDisableOnlyUpdate`), or repointed with `updateRedirect` by supplying a new `toTarget`.
 *
 * An absolute target that names the workspace's OWN origin passes the host oracle trivially (its
 * own host is always allowed there), so it also gets the reserved-path rule — via the same
 * `checkSameOriginDestination` the read path applies to the interpolated `Location` (t91 B1,
 * 2026-09-16). Before this, `/admin`/`/api/...` written as an absolute same-origin target was
 * stored and simply never served, because only the read gate refused it.
 *
 * @throws {RedirectTargetNotAllowedError} Naming which half refused, and why.
 * @complexity O(n) in the target length, plus one or two `OriginRegistryPort`/`canonicalOrigin`
 * reads for absolute targets.
 */
export async function assertTargetAllowed(
  originRegistry: RedirectTargetOracle,
  workspaceId: string,
  target: string,
  reservedSegments: ReadonlySet<string>
): Promise<void> {
  if (!isAbsoluteOrProtocolRelative(target)) {
    const reason = siteRelativeTargetReason({ target, reservedSegments }, {});
    if (reason === null) return;
    throw new RedirectTargetNotAllowedError(
      `toTarget '${target}' is not an allowed redirect destination: ${reason}`
    );
  }
  const ctx: RedirectTargetContext = { workspaceId };
  const allowed = await originRegistry.isAllowedRedirectTarget({ context: ctx, url: target });
  if (!allowed) {
    throw new RedirectTargetNotAllowedError(`toTarget '${target}' is not an allowed redirect destination`);
  }
  // The host oracle only answers "is that host allowed" — a same-origin target passes it by
  // construction, so it still needs the reserved-path check. No try/catch around
  // canonicalOrigin: isAllowedRedirectTarget above only returns true once a canonical origin
  // exists, so a throw here is a real repo/infra error and must surface — the write does not
  // happen (fail closed), not get reworded as a target verdict.
  const verdict = checkSameOriginDestination({ candidate: target, canonical: await originRegistry.canonicalOrigin(ctx), reservedSegments }, {});
  const reason = siteRelativeRefusalReason(verdict);
  if (reason === null) return;
  throw new RedirectTargetNotAllowedError(`toTarget '${target}' is not an allowed redirect destination: ${reason}`);
}
