import type { Routing } from "../../../../routing/routing.js";

/** The redirect write the phase needs from the host's response (an Express `Response` satisfies it). */
interface RedirectPhaseResponse {
  redirect(statusCode: number, location: string): void;
}

/** The host's routing instance: only its two resolve-phase runners are read. */
export type RedirectPhaseRouting = Pick<Routing, "runPreContentPhase" | "runPostContentPhase">;

/**
 * SPEC-009 (Redirects) REQ-18/19: run the registered `pre_content` phase
 * (redirect rules with `overrideContent: true`) before any content lookup,
 * and `post_content` (the default case) only after a content lookup has
 * failed — the exact `pre_content -> content-resolve -> post_content` order
 * ADR-039 §1 documents. Issues the redirect and returns `true` if a phase
 * matched; the caller falls through to its own content/404 handling on `false`.
 * `routing` is the host's routing instance (its phase registry is module state the host owns).
 */
export async function tryRedirectPhase({ phase, path, workspaceId, res, routing }: { phase: "pre_content" | "post_content"; path: string; workspaceId: string; res: RedirectPhaseResponse; routing: RedirectPhaseRouting }, _optional = {}): Promise<boolean> {
  const outcome =
    phase === "pre_content"
      ? await routing.runPreContentPhase({ path: path, ctx: { workspaceId } })
      : await routing.runPostContentPhase({ path: path, ctx: { workspaceId } });
  // Phase runners may resolve content or report a miss; only redirects write a response here.
  if (!outcome || outcome.kind !== "redirect") return false;
  res.redirect(outcome.statusCode, outcome.location);
  return true;
}
