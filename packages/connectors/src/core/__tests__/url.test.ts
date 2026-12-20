import { describe, expect, it } from 'vitest';
import { ConnectorError } from '../errors.js';
import { assertConnectorHttpsUrl } from '../url.js';

function captureError(run: () => unknown): ConnectorError {
  try {
    run();
  } catch (error) {
    if (error instanceof ConnectorError) return error;
    throw error;
  }
  throw new Error('expected a ConnectorError');
}

describe('assertConnectorHttpsUrl', () => {
  it('accepts an absolute https URL, trimming surrounding whitespace', () => {
    expect(assertConnectorHttpsUrl({ url: '  https://mcp.example/sse ' }).toString()).toBe('https://mcp.example/sse');
  });

  it('rejects plain http and names the endpoint', () => {
    const error = captureError(() => assertConnectorHttpsUrl({ url: 'http://mcp.example/sse' }));
    expect(error.code).toBe('CONNECTOR_INVALID_URL');
    expect(error.message).toContain('http://mcp.example/sse');
    expect(error.message).toContain('https');
  });

  it('rejects a value that is not an absolute URL', () => {
    const error = captureError(() => assertConnectorHttpsUrl({ url: 'mcp.example' }));
    expect(error.code).toBe('CONNECTOR_INVALID_URL');
    expect(error.message).toBe('connector endpoint must be an absolute HTTPS URL');
  });
});

it('rejects embedded endpoint credentials without disclosing them', () => {
  const error = captureError(() => assertConnectorHttpsUrl({ url: 'https://user:fixture-secret@mcp.example/mcp' }));
  expect(error.code).toBe('CONNECTOR_INVALID_URL');
  expect(error.message).toContain('credentials');
  expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain('fixture-secret');
});
