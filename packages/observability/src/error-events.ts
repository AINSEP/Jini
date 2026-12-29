/**
 * @file The window-level error lifecycle a UI shell installs once: `error` and `unhandledrejection`
 * listeners that turn whatever was thrown into a fixed `{ message, stack }` pair and hand it to a
 * host-supplied `report`. The host owns the vocabulary (payload kind, channel, bridge); this module
 * owns the fallback text and the teardown. Only the universal `EventTarget`/`Event`
 * globals are used (no DOM lib), so a `Window`, a bare `EventTarget` or a test fake all fit.
 */
import { recordFailureCopy, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { isResizeNotice } from './resize-notice.js';

/** Anything with `addEventListener`/`removeEventListener` — a `Window` in a real shell. */
export type GlobalErrorTarget = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

/**
 * The previous payload captured one value. One captured failure, already capped. Never DOM text, URLs or arguments: only what was thrown.
 * This bridge now receives fixed copy and a blank stack.
 */
export interface GlobalErrorReport {
  readonly message: string;
  /** Retained for host compatibility. A native stack stays in the incident reporter. */
  readonly stack: string;
}

export interface GlobalErrorReportingArgs {
  readonly target: GlobalErrorTarget;
  /** The host's sink; it must not throw (wrap the bridge call), or a broken IPC would recurse. */
  readonly report: (required: GlobalErrorReport, optional?: Record<string, never>) => void;
}

export interface GlobalErrorReportingOptions {
  /** @deprecated The fixed copy and its reference are emitted together. */
  readonly maxMessageLength?: number;
  /** @deprecated Exception stacks are no longer forwarded. */
  readonly maxStackLength?: number;
  readonly reporter?: Pick<ErrorReporter, 'record'>;
  /** Message for a rejection whose reason is not a string or an `Error` in older hosts. This fixed host copy now covers every unhandled rejection. */
  readonly rejectionFallback?: string;
}

interface ErrorEventLike { readonly error?: unknown; readonly message?: string }
interface RejectionEventLike { readonly reason?: unknown }

/**
 * Install once at boot, before the UI mounts. Older shells used the contract "Native browser events retain normal handling: the
 * listeners never call `preventDefault`, so the console still shows the failure." Since that also prints the private exception,
 * these listeners take ownership of reporting and suppress the default console event.
 * @returns Teardown for host/tests. @complexity O(n) capped error text in the reporter, two listeners only.
 */
export function installGlobalErrorReporting(
  required: GlobalErrorReportingArgs,
  { reporter, rejectionFallback = 'An app operation failed.' }: GlobalErrorReportingOptions = {},
): () => void {
  const { target, report } = required;
  const send = ({ event, failure, message, step }: { event: Event; failure: unknown; message: string; step: string }): void => {
    event.preventDefault();
    const copy = recordFailureCopy({ error: failure, step, operation: 'window.error', message }, { reporter });
    report({ message: copy, stack: '' });
  };
  const onError = (event: Event): void => {
    const { error, message } = event as Event & ErrorEventLike;
    if (isResizeNotice({ error, message })) return;
    send({ event, failure: error ?? message, message: 'The app encountered an unexpected error.', step: 'Handle window error' });
  };
  const onRejection = (event: Event): void => {
    send({ event, failure: (event as Event & RejectionEventLike).reason, message: rejectionFallback, step: 'Handle unhandled promise rejection' });
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
