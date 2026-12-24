import type { UserFacingError } from '@jini-ai/core';
import type { CopyToClipboardOptions } from '../../utils/copy-to-clipboard.js';

import { useErrorNotice } from './ErrorNotice.hooks.js';

import { type Translate } from '@jini-ai/core/text';
/** A formatted failure, optional host translation, and injectable clipboard ports. */
export interface ErrorNoticeProps extends CopyToClipboardOptions {
  readonly failure: UserFacingError;
  readonly disclosure?: 'full' | 'id-only';
  readonly t?: Translate;
  readonly className?: string;
  /** History surfaces use polite announcements; active form failures keep the alert default. */
  readonly role?: "alert" | "status";
}

/**
 * Disclose exactly the formatted copy block in native, selectable details. Copying has no recovery effects.
 * Failed writes leave the details available for manual copying; feedback resets with the incident.
 * @complexity O(copyText length) per render/copy; one clipboard write plus the existing fallback on rejection.
 */
export function ErrorNotice({ failure, disclosure = 'full', t = text => text, className = 'notice error', role = 'alert', useErrorNoticeHook = useErrorNotice, ...ports }: ErrorNoticeProps & { useErrorNoticeHook?: typeof useErrorNotice }) {
  const { feedback, copy } = useErrorNoticeHook({ failure, ports });
  const feedbackText = copyFeedbackText({ feedback, copyText: failure.copyText });
  return (
    <div className={className} role={role}>
      <p>{failure.message}</p>
      <p>{failure.action}</p>
      {disclosure === 'id-only' ? (failure.errorId ? <p>{failure.errorId} — {t('Report this error ID.')}</p> : null) : <details>
        <summary>{t('Show details')}</summary>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text' }}>{failure.copyText}</pre>
        <button type="button" className="jini-error-notice__copy" onClick={() => void copy()}>{t('Copy details')}</button>
        {feedbackText !== null ? <p role="status">{t(feedbackText)}</p> : null}
      </details>}
    </div>
  );
}

/** Feedback only describes the incident it copied; a stale result from an earlier incident shows nothing. */
function copyFeedbackText({ feedback, copyText }: { feedback: { text: string; copied: boolean } | null; copyText: string }, _optional = {}): string | null {
  if (!feedback || feedback.text !== copyText) return null;
  return feedback.copied ? 'Copied' : 'Copy failed. Select the details and copy them manually.';
}
