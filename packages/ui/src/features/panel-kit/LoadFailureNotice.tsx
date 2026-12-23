import type { CopyToClipboardOptions } from '../../utils/copy-to-clipboard.js';
import { useLoadRetry, useReferenceCopy } from './LoadFailureNotice.hooks.js';

/** Something a person can quote when reporting the failure, with the host's words for copying it. */
export interface LoadFailureReference {
  readonly id: string;
  readonly label: string;
  readonly copy: string;
  readonly copied: string;
  readonly copyFailed: string;
}

export interface LoadFailureNoticeProps extends CopyToClipboardOptions {
  /** What could not be loaded, in the host's words. */
  readonly message: string;
  /** The server's own reason, shown as plain text under `message`. */
  readonly detail?: string | undefined;
  /** Returning a promise keeps the button busy until it settles. */
  readonly onRetry: () => unknown;
  readonly retryLabel: string;
  readonly retryingLabel: string;
  /** For a host that tracks the retry itself. */
  readonly retrying?: boolean;
  readonly reference?: LoadFailureReference;
  /** `page` stands in for a whole view; `inline` sits inside one. */
  readonly size?: 'page' | 'inline';
  readonly className?: string;
  readonly useLoadRetryHook?: typeof useLoadRetry;
}

/**
 * "Could not load, try again". Keep it mounted while the retry runs (leave the message in place until the
 * load succeeds or fails): the button is never `disabled`, so keyboard focus stays on it.
 * Each finished retry re-inserts the message, so a second failure with the same words is announced again.
 * Styles: `@jini-ai/ui/load-failure.css`.
 */
export function LoadFailureNotice({ message, detail, onRetry, retryLabel, retryingLabel, retrying = false, reference,
  size = 'inline', className, useLoadRetryHook = useLoadRetry, ...ports }: LoadFailureNoticeProps) {
  const { busy, attempt, retry } = useLoadRetryHook({ onRetry, retrying });
  return (
    <div className={['jini-load-failure', `jini-load-failure--${size}`, className].filter(Boolean).join(' ')}>
      <div role="alert">
        <p key={`message-${attempt}`} className="jini-load-failure-message">{message}</p>
        {detail ? <p key={`detail-${attempt}`} className="jini-load-failure-detail">{detail}</p> : null}
      </div>
      {reference ? <ReferenceLine reference={reference} ports={ports} /> : null}
      <button type="button" className="jini-load-failure-retry" aria-disabled={busy} onClick={() => void retry()}>
        {busy ? retryingLabel : retryLabel}
      </button>
      <span role="status" className="jini-load-failure-hidden">{busy ? retryingLabel : ''}</span>
    </div>
  );
}

function ReferenceLine({ reference, ports, useReferenceCopyHook = useReferenceCopy }: {
  reference: LoadFailureReference; ports: CopyToClipboardOptions; useReferenceCopyHook?: typeof useReferenceCopy;
}) {
  const { result, copy } = useReferenceCopyHook({ ports });
  const current = result?.id === reference.id ? result : null;
  return (
    <p className="jini-load-failure-reference">
      <span>{reference.label} <span className="jini-load-failure-id">{reference.id}</span></span>
      <button type="button" onClick={() => void copy({ id: reference.id })}>{reference.copy}</button>
      <span role="status">{current ? (current.copied ? reference.copied : reference.copyFailed) : ''}</span>
    </p>
  );
}
