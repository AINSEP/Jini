import { describe, expect, it } from 'vitest';
import { CONNECTOR_ERROR_CODES, ConnectorError } from '../errors.js';

describe('ConnectorError', () => {
  it('carries its code, message and name', () => {
    const error = new ConnectorError({ code: 'CONNECTOR_NOT_FOUND', message: "connector 'acme/docs' was not found" });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ConnectorError');
    expect(error.code).toBe('CONNECTOR_NOT_FOUND');
    expect(error.message).toBe("connector 'acme/docs' was not found");
    expect(error.cause).toBeUndefined();
  });

  it('keeps a cause when one is supplied', () => {
    const cause = new Error('offline');
    const error = new ConnectorError({ code: 'CONNECTOR_REGISTRY_UNAVAILABLE', message: 'registry down', cause });
    expect(error.cause).toBe(cause);
  });

  it('publishes exactly the documented codes', () => {
    expect(CONNECTOR_ERROR_CODES).toEqual([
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
    ]);
  });
});
