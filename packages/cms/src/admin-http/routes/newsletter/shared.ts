import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { ToolInputError } from "@jini-ai/core";
import type { JsonRouteAuthorize } from "@jini-ai/core/contracts/server";
import { rejectRoute, RouteRefusalError } from "@jini-ai/core/errors/route-refusal";

import type { NewsletterEntityType, NewsletterErrorMapper } from "../../http/newsletter.js";

/**
 * @file Shared admission, parameter and error rules for the `newsletter` admin route specs.
 *
 * Every hand-written newsletter route had the same shape: permission check, `await
 * deps.newsletterReady`, the work, and one `catch` that sent typed domain errors through the
 * host's error table and everything else to the redacted 500. The specs keep that shape:
 * {@link admitNewsletterRequest} is the first two steps, {@link runNewsletterRoute} is the `catch`.
 */

/** The principal fields these routes read: only the id, as the actor of a campaign write. */
export interface NewsletterRoutePrincipal { id: string }

/** The fields every newsletter route reads besides its own collaborators. */
export interface NewsletterRouteBaseDeps {
  workspaceId: string;
  /** The host's boot promise for its newsletter tables; awaited after the permission check, never before. */
  newsletterReady: PromiseLike<unknown>;
  /** The host's typed-error table (see {@link NewsletterErrorMapper}). */
  mapNewsletterError: NewsletterErrorMapper;
}

/**
 * The permission check, then the boot-readiness wait — in that order, so a refused caller never
 * waits on (or learns about) the host's table migrations.
 * @complexity O(1) plus the injected authorizer and the readiness promise.
 */
export async function admitNewsletterRequest(
  { authorize, permission, entityType, deps }: {
    authorize: JsonRouteAuthorize | undefined; permission: string; entityType: NewsletterEntityType; deps: Pick<NewsletterRouteBaseDeps, "newsletterReady">;
  },
  _optional: Record<string, never> = {},
): Promise<void> {
  if (!authorize) throw new Error("newsletter admin route has no authorizer");
  // By-id routes also omit entityId: adding it would change the host grant decision.
  await authorize({ permission, entityType });
  await deps.newsletterReady;
}

/** The authenticated principal's id, recorded as a campaign write's actor. @complexity O(1). */
export function newsletterActorId({ context }: { context: NewsletterRoutePrincipal | undefined }, _optional: Record<string, never> = {}): string {
  if (!context) throw new Error("newsletter admin route has no authenticated principal");
  return context.id;
}

/**
 * Runs one route body under the newsletter `catch`. `listPaging` routes (list-campaigns,
 * list-send-log) also answered a malformed `limit`/`cursor` (`ToolInputError` from the shared
 * list-page helpers, or from a repo decoding the cursor) as their own 400; no other route did, so
 * for them it stays an unexpected failure.
 * Existing route refusals bypass the host mapper; unmapped failures are rethrown unchanged.
 * @complexity O(1) around `run`.
 */
export async function runNewsletterRoute<T>(
  { mapError, run, reporter }: { mapError: NewsletterErrorMapper; run: () => Promise<T>; reporter?: Pick<ErrorReporter, "record"> | undefined },
  { listPaging = false }: { listPaging?: boolean } = {},
): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (listPaging && err instanceof ToolInputError) rejectRoute({ status: 400, error: recordFailureCopy({ error: err, operation: "http.newsletter", step: "Read newsletter list", message: "The newsletter list cursor is invalid. Refresh the list and try again." }, { reporter }), code: "VALIDATION_ERROR" });
    if (err instanceof RouteRefusalError) throw err;
    const mapped = reporter ? mapError({ err }, { reporter }) : mapError({ err });
    if (!mapped) throw err;
    throw new RouteRefusalError({ status: mapped.status, body: mapped.body });
  }
}
