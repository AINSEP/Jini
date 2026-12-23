/**
 * @file The connector domain's one typed error.
 *
 * A connector call fails for a small, closed set of reasons and every caller
 * (agent tool, React card, MCP adapter) branches on the same vocabulary. Each
 * message names the listing id or URL it is about, so an operator can act on it
 * without reading a log line; the code is the stable part a caller matches on.
 */

export const CONNECTOR_ERROR_CODES = [
  'CONNECTOR_REGISTRY_UNAVAILABLE',
  'CONNECTOR_REGISTRY_TOO_LARGE',
  'CONNECTOR_REGISTRY_TIMEOUT',
  'CONNECTOR_REGISTRY_INVALID_RESPONSE',
  'CONNECTOR_CACHE_INVALID',
  'CONNECTOR_CACHE_READ_FAILED',
  'CONNECTOR_CACHE_WRITE_FAILED',
  'CONNECTOR_INVALID_URL',
  'CONNECTOR_FILE_INVALID_JSON',
  'CONNECTOR_FILE_INVALID_SERVER',
  'CONNECTOR_FILE_READ_FAILED',
  'CONNECTOR_FOLDER_WATCH_FAILED',
  'CONNECTOR_FILE_WRITE_FAILED',
  'CONNECTOR_LOCAL_NOT_ALLOWED',
  'CONNECTOR_ID_CONFLICT',
  'CONNECTOR_NOT_FOUND',
  'CONNECTOR_INSTALL_CANCELLED',
  'CONNECTOR_CONTEXT_CHANGED',
  'CONNECTOR_LIST_FAILED',
  'CONNECTOR_CONNECT_FAILED',
  'CONNECTOR_DISCONNECT_FAILED',
  'CONNECTOR_TOGGLE_FAILED',
  'CONNECTOR_APPROVAL_STALE',
  'CONNECTOR_APPROVAL_UNAVAILABLE',
  'CONNECTOR_APPROVAL_DECLINED',
  'CONNECTOR_APPROVAL_EXPIRED',
  'CONNECTOR_APPROVAL_ABANDONED',
  'CONNECTOR_INVALID_ARGUMENTS',
  'CONNECTOR_UNSUPPORTED_HEADERS',
  'CONNECTOR_AUTH_MODE_CONFLICT',
  'CONNECTOR_URL_REFUSED',
  'CONNECTOR_UNREACHABLE',
  'CONNECTOR_CHECK_FAILED',
  'CONNECTOR_PROBE_UNCONFIGURED',
  // Sign-in failures keep the OAuth service's own code, so a host can act on or translate each one.
  'OAUTH_PROVIDER_UNREACHABLE',
  'OAUTH_PROVIDER_REJECTED',
  'OAUTH_INVALID_STATE',
  'OAUTH_INVALID_GRANT',
  'OAUTH_AUTHORIZATION_PENDING',
  'OAUTH_SLOW_DOWN',
  'OAUTH_ACCESS_DENIED',
  'OAUTH_EXPIRED_TOKEN',
  'OAUTH_UNSUPPORTED_GRANT',
  'OAUTH_MALFORMED_RESPONSE',
  'OAUTH_RESOURCE_MISMATCH',
  'OAUTH_UNSAFE_ENDPOINT',
  'OAUTH_INVALID_REQUEST',
  'OAUTH_AUTHORIZATION_CANCELLED',
  'OAUTH_AUTHORIZATION_EXPIRED',
] as const;

export type ConnectorErrorCode = (typeof CONNECTOR_ERROR_CODES)[number];

export interface ConnectorErrorInput {
  readonly code: ConnectorErrorCode;
  readonly message: string;
  readonly cause?: unknown;
}

export class ConnectorError extends Error {
  readonly code: ConnectorErrorCode;

  constructor({ code, message, cause }: ConnectorErrorInput) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ConnectorError';
    this.code = code;
  }
}
