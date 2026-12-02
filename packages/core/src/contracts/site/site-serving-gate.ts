import type { SiteServeStatus } from './recovery-reconcile-interrupted-migration.js';

export async function siteServingDecision({ path, exactPaths, prefixes, readStatus }: {
  path: string; exactPaths: ReadonlySet<string>; prefixes: readonly string[]; readStatus: () => Promise<SiteServeStatus>;
}, _optional = {}): Promise<'serve' | 'blocked'> {
  if (exactPaths.has(path)) return 'serve';
  if (prefixes.some((prefix) => path.startsWith(prefix))) return 'serve';
  const status = await readStatus();
  return status !== 'BLOCKED_PENDING_RECOVERY' ? 'serve' : 'blocked';
}

export async function dispatchSiteServingGate(required: Parameters<typeof siteServingDecision>[0] & {
  serve: () => void; blocked: () => void; failure: (error: unknown) => void;
}, _optional = {}): Promise<void> {
  try {
    const decision = await siteServingDecision(required);
    if (decision === 'serve') {
      required.serve();
      return;
    }

    required.blocked();
  } catch (error) {
    required.failure(error);
  }
}

/**
 * @file ADR-041/043/044/045 re-audit (2026-07-16, TM-adr041-043-044-045-audit-001, round-2
 * external audit, codex finding `R2-F2-BLOCK-NOT-ENFORCED`) — closes the residual half of
 * Finding 2. `bootstrap.ts`'s `database-migration-reconciliation` module (Finding 2's round-2 fix)
 * correctly DETECTS a crash-interrupted migration and flips `siteStatusRepo` to
 * `BLOCKED_PENDING_RECOVERY`, but detection alone does not satisfy ADR-041 §3's "blocking normal
 * site open until resolved" — nothing previously consumed that status to actually refuse a
 * request. `index.ts` only gates `app.listen()` on `bootResult.ok`, and the reconciliation module
 * treats a detected interruption as a successful `prepare()` (correctly — see below), so the
 * socket opened to full normal traffic regardless of `siteStatus`. This middleware is the missing
 * enforcement point.
 *
 * Scope of the block, per ADR-041 §3's own language ("routes to Recovery, blocking normal site
 * open") and its `PENDING_MIGRATION` precedent ("admin reachable, public serving refused"): while
 * `siteStatus === "BLOCKED_PENDING_RECOVERY"`, every request is refused EXCEPT the allowlisted
 * paths below, which stay reachable so an operator can authenticate and use Recovery to actually
 * resolve the interruption. This deliberately does NOT abort boot / refuse to `listen()` (the
 * external auditor's alternative suggestion) — the ADR's own text requires Recovery to remain
 * reachable, and process-level abort would lock operators out of the only path to fix it.
 *
 * Disclosed, accepted-risk gap (external audit, codex finding `R3-F2-CORS-PRECEDES-GATE`,
 * explicitly classified non-blocking): `applyDevCors` is mounted before this gate in `app.ts` and
 * terminates every `OPTIONS` preflight with a bare 204 before this middleware runs, so preflight
 * requests are never gated. This has no invariant impact — `OPTIONS` never reaches a real handler
 * or mutates state; the actual method that follows a preflight (`GET`/`POST`/etc.) DOES pass
 * through this gate normally. Not fixed here: reordering risks stripping CORS headers off this
 * gate's own 503 responses, which would make them an opaque failure to a cross-origin admin SPA.
 */
export function mountSiteServingGate<TRequest, TResponse>(required: {
  mount: (handler: (request: TRequest, response: TResponse, next: (error?: unknown) => void) => Promise<void>) => unknown;
  requestPath: (required: { request: TRequest }) => string;
  blocked: (required: { response: TResponse }) => void;
  exactPaths: ReadonlySet<string>; prefixes: readonly string[];
  readStatus: Parameters<typeof siteServingDecision>[0]['readStatus'];
}, _optional: Record<string, never> = {}): void {
  // Frameworks that do not observe async middleware rejections still need explicit forwarding.
  required.mount((request, response, next) => dispatchSiteServingGate({
    path: required.requestPath({ request }), exactPaths: required.exactPaths, prefixes: required.prefixes,
    readStatus: required.readStatus, serve: next, blocked: () => required.blocked({ response }), failure: next,
  }));
}
