import { UNAVAILABLE_ERROR_ID } from '../../errors/reporter.js';
import { redactSecrets } from '../../redact.js';
import type { CaptureTextOptions } from './capture.js';

/** The model-facing receipts used by the tool boundary. A quoted ID elsewhere is ordinary output. */
const TOOL_RECEIPT = /^Error (ERR-[A-F0-9]{4}(?:-[A-F0-9]{4}){3}): /;
const TOOL_SUPPORT_COPY = /^The tool could not finish\. Share the error reference with support\. \(error (ERR-[A-F0-9]{4}(?:-[A-F0-9]{4}){3})\)$/;

function receiptId(text: string | null | undefined): string | undefined {
  return text ? TOOL_RECEIPT.exec(text)?.[1] ?? TOOL_SUPPORT_COPY.exec(text)?.[1] : undefined;
}

/** An uncorrelated tool echo can identify the host's existing incident without exporting its output. */
export function toolIncidentEcho({ errorMessage, content }: { errorMessage: string | null | undefined; content: string | null },
  { exactSecrets = [] }: Pick<CaptureTextOptions, 'exactSecrets'>,
) {
  const id = receiptId(errorMessage) ?? receiptId(content);
  // Incident IDs have already passed the receipt pattern. All-numeric parts can otherwise look
  // like a credit card to the general code scrubber, so only the host's actual secrets apply here.
  const errorId = id !== undefined && id !== UNAVAILABLE_ERROR_ID
    && redactSecrets({ input: id }, { exactSecrets, policy: 'exact-only' }) === id ? id : undefined;
  return { errorId, diagnostic: errorMessage?.replace(TOOL_RECEIPT, '') };
}
