import { expect, it } from 'vitest';
import {
  NewsletterValidationError, NewsletterSubscriberNotFoundError, NewsletterCampaignNotEditableError,
  NewsletterDefaultListProtectedError, NewsletterConflictError, NewsletterLaunchGateBlockedError,
  NewsletterCampaignNotFoundError, NewsletterListNotFoundError, NewsletterSubscriptionNotFoundError, NewsletterForbiddenError,
} from '../errors.js';
import { newsletterErrorResponse } from '../http-error-responses.js';

it('all ten known classes keep their status and code and use catalog copy with the recorded incident', () => {
  const errorId = 'ERR-0123-4567-89AB-CDEF';
  const recorded: unknown[] = [];
  const cases = [
    { err: new NewsletterValidationError({ message: 'invalid', field: 'name', reason: 'empty' }), status: 400, body: { error: 'Check the newsletter settings and try again. (error ERR-0123-4567-89AB-CDEF)', code: 'NEWSLETTER_VALIDATION_ERROR', details: { field: 'name', reason: 'empty' } } },
    { err: new NewsletterSubscriberNotFoundError({ message: 'subscriber', subscriberId: 'sub' }), status: 400, body: { error: 'The subscriber could not be found. Refresh the subscriber list. (error ERR-0123-4567-89AB-CDEF)', code: 'NEWSLETTER_SUBSCRIBER_NOT_FOUND', details: { subscriberId: 'sub' } } },
    { err: new NewsletterCampaignNotEditableError({ message: 'editable', currentStatus: 'sent', attemptedAction: 'edit' }), status: 409, body: { error: 'This campaign can no longer be edited. Create a new draft to make changes. (error ERR-0123-4567-89AB-CDEF)', code: 'NEWSLETTER_CAMPAIGN_NOT_EDITABLE', details: { currentStatus: 'sent', attemptedAction: 'edit' } } },
    { err: new NewsletterDefaultListProtectedError({ message: 'protected', listId: 'list' }), status: 409, body: { error: 'The default newsletter list cannot be removed. (error ERR-0123-4567-89AB-CDEF)', code: 'NEWSLETTER_DEFAULT_LIST_PROTECTED', details: { listId: 'list' } } },
    { err: new NewsletterConflictError({ message: 'conflict', entity: 'campaign', id: 'id', expectedVersion: 1, actualVersion: 2 }), status: 409, body: { error: 'The newsletter record changed. Refresh it before trying again. (error ERR-0123-4567-89AB-CDEF)', code: 'NEWSLETTER_CONFLICT', details: { entity: 'campaign', id: 'id', expectedVersion: 1, actualVersion: 2 } } },
    { err: new NewsletterLaunchGateBlockedError({ message: 'blocked', unmetPreconditions: ['sender'] }), status: 409, body: { error: 'Complete the newsletter sending setup before trying again. (error ERR-0123-4567-89AB-CDEF)', code: 'NEWSLETTER_LAUNCH_GATE_BLOCKED', details: { unmetPreconditions: ['sender'] } } },
    { err: new NewsletterCampaignNotFoundError('campaign'), status: 404, body: { error: 'This campaign could not be found. Refresh the campaign list. (error ERR-0123-4567-89AB-CDEF)', code: 'NEWSLETTER_CAMPAIGN_NOT_FOUND' } },
    { err: new NewsletterListNotFoundError('list'), status: 404, body: { error: 'This newsletter list could not be found. Refresh the lists. (error ERR-0123-4567-89AB-CDEF)', code: 'NEWSLETTER_LIST_NOT_FOUND' } },
    { err: new NewsletterSubscriptionNotFoundError('subscription'), status: 404, body: { error: 'This subscription could not be found. Refresh the subscriber list. (error ERR-0123-4567-89AB-CDEF)', code: 'NEWSLETTER_SUBSCRIPTION_NOT_FOUND' } },
    { err: new NewsletterForbiddenError('forbidden'), status: 403, body: { error: 'You do not have permission to make this newsletter change. (error ERR-0123-4567-89AB-CDEF)', code: 'FORBIDDEN' } },
  ];
  const reporter = { record: ({ error }: { error: unknown }) => { recorded.push(error); return { errorId }; } };
  for (const { err, status, body } of cases) expect(newsletterErrorResponse({ err }, { reporter })).toEqual({ status, body });
  expect(recorded).toEqual(cases.map(({ err }) => err));
});

it('an unknown error with a secret-shaped message falls through', () => {
  expect(newsletterErrorResponse({ err: new Error('token=secret-password') })).toBeUndefined();
});
