import { formatIncidentCopy } from '@jini-ai/core/errors/reporter';

/** A server's error words with its incident id, so a report can quote it. Words that already carry the
 *  id keep it once. */
export function withErrorReference({ message, errorId }: { message: string; errorId: string | undefined }): string {
  return formatIncidentCopy({ message, reference: errorId === undefined || message.includes(errorId) ? undefined : errorId });
}
