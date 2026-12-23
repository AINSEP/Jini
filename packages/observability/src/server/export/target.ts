/** @file Refuses an export address or header that would put a secret into saved settings. */
import type { ObservabilityExportTarget } from '@jini-ai/core/contracts/observability-module';

/** The export settings were refused and nothing was changed. The message never repeats the address
 * or a header value. */
export class InvalidObservabilityExportTarget extends Error {
  readonly code = 'observability_export_target_refused';
}

const SIGN_IN_HEADER = /auth|cookie|token|secret|password|signature|key/i;

function address(endpoint: string): URL {
  try {
    return new URL(endpoint);
  } catch {
    throw new InvalidObservabilityExportTarget('The export address is not a complete web address.');
  }
}

/** Returns the address's host, the only part a status shows. */
export function requireSafeTarget(target: ObservabilityExportTarget): string {
  const url = address(target.endpoint);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new InvalidObservabilityExportTarget('The export address must start with https:// or http://.');
  }
  if (url.username !== '' || url.password !== '' || /[?#]/.test(target.endpoint)) {
    throw new InvalidObservabilityExportTarget(
      'The export address must not hold a user name, password, query string or fragment.',
    );
  }
  for (const [name, header] of Object.entries(target.headers ?? {})) {
    if ('value' in header && SIGN_IN_HEADER.test(name)) {
      throw new InvalidObservabilityExportTarget(
        `The export header "${name}" signs in, so it must name a stored secret instead of holding a value.`,
      );
    }
  }
  return url.host;
}
