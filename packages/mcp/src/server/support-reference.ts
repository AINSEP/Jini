import { UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';

/** Ask for a support reference only when an incident was recorded; the placeholder names none. */
export function withSupportReference({ message, errorId }: { message: string; errorId: string }): string {
  return errorId === UNAVAILABLE_ERROR_ID ? message : `${message} Share the error reference with support. (error ${errorId})`;
}
