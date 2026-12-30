import { formatIncidentCopy, recordFailureCopy, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { decodeApiError } from '@jini-ai/protocol';

/** A server's error words with its incident id, so a report can quote it. Words that already carry the
 *  id keep it once. */
export function withErrorReference({ message, errorId }: { message: string; errorId: string | undefined }): string {
  return formatIncidentCopy({ message, reference: errorId === undefined || message.includes(errorId) ? undefined : errorId });
}

/** The incident id a server sent: in an error body, on an error, or in an SDK error's parsed `payload`. */
export function serverErrorId(value: unknown): string | undefined {
  const payload = value !== null && typeof value === 'object' && 'payload' in value ? value.payload : undefined;
  return decodeApiError({ body: value }).errorId ?? decodeApiError({ body: payload }).errorId;
}

/** Records a failed assistant response and answers with fixed copy. A server's incident id is the one
 *  recorded and quoted, so one failure keeps one id. */
export function recordStreamFailure({ error, message }: { error: unknown; message: string },
  { reporter }: { reporter?: Pick<ErrorReporter, 'record'> | undefined } = {},
): string {
  const errorId = serverErrorId(error);
  const copy = recordFailureCopy({ error, message, step: 'Read assistant response', operation: 'chat.stream' }, {
    reporter: reporter && errorId ? { record: required => reporter.record(required, { errorId }) } : reporter,
  });
  return errorId ? withErrorReference({ message, errorId }) : copy;
}
