import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import {
  NewsletterCampaignNotEditableError,
  NewsletterCampaignNotFoundError,
  NewsletterConflictError,
  NewsletterDefaultListProtectedError,
  NewsletterForbiddenError,
  NewsletterLaunchGateBlockedError,
  NewsletterListNotFoundError,
  NewsletterSubscriberNotFoundError,
  NewsletterSubscriptionNotFoundError,
  NewsletterValidationError,
} from "./errors.js";

/**
 * @file The newsletter typed-error -> HTTP table, owned here because the error classes are this
 * feature's. The admin route specs (`@jini-ai/cms/admin-http/routes/newsletter/*`) receive it as
 * their injected `mapNewsletterError`; anything it does not own answers `undefined`, so the spec
 * rethrows it and the admin failure port writes the redacted 500 (operation `http/newsletter`).
 */

/**
 * Ordered `errorClass -> mapper` table backing `newsletterErrorResponse`. Order matters only in
 * that every listed class must be checked before the unmapped fallthrough — the classes
 * themselves are disjoint (none is a subclass of another here), so relative order among them is
 * not significant.
 */
const NEWSLETTER_ERROR_MAPPERS: ReadonlyArray<
  readonly [abstract new (...args: never[]) => Error, (err: never) => { status: number; body: { error: string } & Record<string, unknown> }]
> = [
  [
    NewsletterValidationError,
    (err: NewsletterValidationError) => ({
      status: 400,
      body: { error: "Check the newsletter settings and try again.", code: "NEWSLETTER_VALIDATION_ERROR", details: { field: err.field, reason: err.reason } },
    }),
  ],
  [
    NewsletterSubscriberNotFoundError,
    (err: NewsletterSubscriberNotFoundError) => ({
      status: 400,
      body: { error: "The subscriber could not be found. Refresh the subscriber list.", code: "NEWSLETTER_SUBSCRIBER_NOT_FOUND", details: { subscriberId: err.subscriberId } },
    }),
  ],
  [
    NewsletterCampaignNotEditableError,
    (err: NewsletterCampaignNotEditableError) => ({
      status: 409,
      body: {
        error: "This campaign can no longer be edited. Create a new draft to make changes.",
        code: "NEWSLETTER_CAMPAIGN_NOT_EDITABLE",
        details: { currentStatus: err.currentStatus, attemptedAction: err.attemptedAction },
      },
    }),
  ],
  [
    NewsletterDefaultListProtectedError,
    (err: NewsletterDefaultListProtectedError) => ({
      status: 409,
      body: { error: "The default newsletter list cannot be removed.", code: "NEWSLETTER_DEFAULT_LIST_PROTECTED", details: { listId: err.listId } },
    }),
  ],
  [
    NewsletterConflictError,
    (err: NewsletterConflictError) => ({
      status: 409,
      body: {
        error: "The newsletter record changed. Refresh it before trying again.",
        code: "NEWSLETTER_CONFLICT",
        details: { entity: err.entity, id: err.id, expectedVersion: err.expectedVersion, actualVersion: err.actualVersion },
      },
    }),
  ],
  [
    NewsletterLaunchGateBlockedError,
    (err: NewsletterLaunchGateBlockedError) => ({
      status: 409,
      body: { error: "Complete the newsletter sending setup before trying again.", code: "NEWSLETTER_LAUNCH_GATE_BLOCKED", details: { unmetPreconditions: err.unmetPreconditions } },
    }),
  ],
  [
    NewsletterCampaignNotFoundError,
    () => ({ status: 404, body: { error: "This campaign could not be found. Refresh the campaign list.", code: "NEWSLETTER_CAMPAIGN_NOT_FOUND" } }),
  ],
  [
    NewsletterListNotFoundError,
    () => ({ status: 404, body: { error: "This newsletter list could not be found. Refresh the lists.", code: "NEWSLETTER_LIST_NOT_FOUND" } }),
  ],
  [
    NewsletterSubscriptionNotFoundError,
    () => ({ status: 404, body: { error: "This subscription could not be found. Refresh the subscriber list.", code: "NEWSLETTER_SUBSCRIPTION_NOT_FOUND" } }),
  ],
  [NewsletterForbiddenError, () => ({ status: 403, body: { error: "You do not have permission to make this newsletter change.", code: "FORBIDDEN" } })],
];

/**
 * Pure typed-error -> `{status, body}` mapping, applied uniformly across every admin route
 * (errors.spec.md §2 is the canonical code -> HTTP-status registry; api.spec.md §6's per-endpoint
 * tables are a representative, non-exhaustive subset of which of these codes each endpoint's
 * underlying chokepoint can actually raise — e.g. `CREATE_CAMPAIGN`/`SCHEDULE_CAMPAIGN` can both
 * surface `NEWSLETTER_LIST_NOT_FOUND` via `campaign-write-service.ts`'s `requireEditableListId`
 * even though that endpoint's own api.spec.md row doesn't separately enumerate it). `undefined`
 * for an error this feature does not own.
 * @complexity O(n) in the fixed 10-entry table.
 */
export function newsletterErrorResponse(
  { err }: { err: unknown },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): { status: number; body: Record<string, unknown> } | undefined {
  for (const [ErrorClass, mapper] of NEWSLETTER_ERROR_MAPPERS) {
    if (!(err instanceof ErrorClass)) continue;
    const result = mapper(err as never);
    const message = recordFailureCopy({
      error: err, step: "Handle newsletter request", operation: "http.newsletter", message: result.body.error,
    }, { reporter });
    return { ...result, body: { ...result.body, error: message } };
  }
  return undefined;
}
