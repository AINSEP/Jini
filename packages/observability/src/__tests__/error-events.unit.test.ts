import { expect, test } from 'vitest';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';

import { installGlobalErrorReporting, type GlobalErrorReport } from '../error-events.js';

/**
 * @file `installGlobalErrorReporting`: fixed copy, browser defaults suppressed and teardown removes both listeners.
 * The previous contract was capped text, fallbacks, native handling kept, teardown removes both listeners.
 * Teardown still matters when the shell rebinds its diagnostics bridge.
 */

function dispatchError({ target, error, message }: { target: EventTarget; error: unknown; message: string }) {
  const event = Object.assign(new Event('error', { cancelable: true }), { error, message });
  target.dispatchEvent(event);
  return event;
}

function dispatchRejection({ target, reason }: { target: EventTarget; reason: unknown }) {
  target.dispatchEvent(Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason }));
}

function install({ reporter }: { reporter?: Pick<ErrorReporter, 'record'> } = {}) {
  const target = new EventTarget();
  const sent: GlobalErrorReport[] = [];
  const dispose = installGlobalErrorReporting({ target, report: (report) => { sent.push(report); } }, reporter ? { reporter } : {});
  return { target, sent, dispose };
}

const ERROR_COPY = 'The app encountered an unexpected error.';
const REJECTION_COPY = 'An app operation failed.';
const FIRST_ID = 'ERR-1111-1111-1111-0001';
const SECOND_ID = 'ERR-1111-1111-1111-0002';
/** A real reporter over recording ports handing out deterministic incident IDs. */
const recording = () => createRecordingReporter({ ids: [FIRST_ID, SECOND_ID], iso: '2026-01-01T00:00:00.000Z' });
const ID = 'ERR-0123-4567-89AB-CDEF';

test('an error event records the original once, suppresses the native raw log and forwards its reference', () => {
  const target = new EventTarget();
  const sent: GlobalErrorReport[] = [];
  const recorded: unknown[] = [];
  installGlobalErrorReporting({ target, report: (report) => { sent.push(report); } }, {
    reporter: { record: ({ error }) => { recorded.push(error); return { errorId: ID }; } },
  });
  const failure = new Error('private application detail');
  failure.stack = 'private stack';
  const event = dispatchError({ target, error: failure, message: 'private fallback' });
  expect(event.defaultPrevented).toBe(true);
  expect(recorded).toEqual([failure]);
  expect(sent).toEqual([{ message: `${ERROR_COPY} (error ${ID})`, stack: '' }]);
});

test('an error event without an Error object keeps the browser message out of the exported record', () => {
  const { reporter, reports } = recording();
  const { target, sent } = install({ reporter });
  dispatchError({ target, error: undefined, message: 'private browser message' });
  expect(sent).toEqual([{ message: `${ERROR_COPY} (error ${FIRST_ID})`, stack: '' }]);
  expect(reports).toHaveLength(1);
});

test('string and object rejections both use fixed recovery copy', () => {
  const { reporter, reports } = recording();
  const { target, sent } = install({ reporter });
  dispatchRejection({ target, reason: 'private rejection' });
  dispatchRejection({ target, reason: { code: 7 } });
  expect(sent).toEqual([
    { message: `${REJECTION_COPY} (error ${FIRST_ID})`, stack: '' },
    { message: `${REJECTION_COPY} (error ${SECOND_ID})`, stack: '' },
  ]);
  expect(reports).toHaveLength(2);
});

test('keeps the host rejection fallback and leaves the reference copyable', () => {
  const target = new EventTarget();
  const sent: GlobalErrorReport[] = [];
  const { reporter, reports } = recording();
  installGlobalErrorReporting({ target, report: (report) => { sent.push(report); } },
    { maxMessageLength: 3, maxStackLength: 2, rejectionFallback: 'Please reopen the panel.', reporter });
  dispatchRejection({ target, reason: 42 });
  expect(sent).toEqual([{ message: `Please reopen the panel. (error ${FIRST_ID})`, stack: '' }]);
  expect(reports).toHaveLength(1);
});

test('teardown removes both listeners', () => {
  const { target, sent, dispose } = install();
  dispatchRejection({ target, reason: 'before' });
  dispose();
  dispatchError({ target, error: new Error('after'), message: 'after' });
  dispatchRejection({ target, reason: 'after dispose' });
  expect(sent).toHaveLength(1);
});

test('events missing stack or text both report the fixed error copy', () => {
  const { reporter, reports } = recording();
  const { target, sent } = install({ reporter });
  const bare = new Error('bare');
  delete (bare as { stack?: string }).stack;
  target.dispatchEvent(Object.assign(new Event('error'), { error: bare }));
  target.dispatchEvent(new Event('error'));
  expect(sent).toEqual([
    { message: `${ERROR_COPY} (error ${FIRST_ID})`, stack: '' },
    { message: `${ERROR_COPY} (error ${SECOND_ID})`, stack: '' },
  ]);
  expect(reports).toHaveLength(2);
});

test("the browser's resize loop notice is left alone, and a thrown error with its words still reports", () => {
  const { reporter, reports } = recording();
  const { target, sent } = install({ reporter });
  const skipped = dispatchError({ target, error: null, message: 'ResizeObserver loop limit exceeded' });
  dispatchError({ target, error: undefined, message: 'ResizeObserver loop completed with undelivered notifications.' });
  expect(skipped.defaultPrevented).toBe(false);
  expect(sent).toEqual([]);
  expect(reports).toHaveLength(0);
  dispatchError({ target, error: new Error('ResizeObserver loop limit exceeded'), message: 'ResizeObserver loop limit exceeded' });
  expect(sent).toEqual([{ message: `${ERROR_COPY} (error ${FIRST_ID})`, stack: '' }]);
});
