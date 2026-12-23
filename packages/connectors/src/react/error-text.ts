/** @file How a typed failure is worded on the page: the host's translation, else the error's own text. */

import type { ConnectorError, ConnectorErrorCode } from '../core/errors.js';

/** Returns the host's wording for a code, or `undefined` to keep the built-in message. */
export type ConnectorErrorText = (code: ConnectorErrorCode, error: ConnectorError) => string | undefined;

export function failureText(error: ConnectorError, errorText: ConnectorErrorText | undefined): string {
  return errorText?.(error.code, error) ?? error.message;
}
