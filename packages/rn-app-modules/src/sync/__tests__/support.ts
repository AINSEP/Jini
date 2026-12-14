/**
 * @file Shared builders for the Sync behavioral tests.
 *
 * Not a test file (no `*.test.ts`), so the runner never collects it. It only constructs the
 * values a test drives the fixture with: a synthetic note and a well-formed queued mutation.
 */
import type { QueuedMutation, SyncScope } from '../core/contracts.js';
import { syncMutationFingerprint } from '../core/fingerprint.js';
import type { SyntheticNote } from '../testing/fixture.js';

/** A synthetic note value. */
export function note(required: { title: string; body?: string }): SyntheticNote {
  return Object.freeze({ title: required.title, body: required.body ?? '' });
}

/** A queued mutation with a canonical fingerprint, suitable for a direct host call. */
export function queuedMutation<T>(required: {
  mutationId: string;
  scope: SyncScope;
  grantEpoch: number;
  id: string;
  value: T;
  baseRevision: number;
  dispatched?: boolean;
}): QueuedMutation<T> {
  return Object.freeze({
    mutationId: required.mutationId,
    scope: required.scope,
    grantEpoch: required.grantEpoch,
    id: required.id,
    value: required.value,
    baseRevision: required.baseRevision,
    fingerprint: syncMutationFingerprint({ value: required.value }),
    dispatched: required.dispatched ?? false,
    status: 'pending',
    message: null,
  });
}
