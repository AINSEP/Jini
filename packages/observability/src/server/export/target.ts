/** @file Refuses an export address or header that would put a secret into saved settings. */
import type { ObservabilityExportHeader, ObservabilityExportTarget } from '@jini-ai/core/contracts/observability-module';
import { redactSecrets } from '@jini-ai/core';

/** The export settings were refused and nothing was changed. The message never repeats the address
 * or a header value. */
export class InvalidObservabilityExportTarget extends Error {
  readonly code = 'observability_export_target_refused';
}

function address(endpoint: string): URL {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch (cause) {
    throw new InvalidObservabilityExportTarget('The export address is not a complete web address.', { cause });
  }
  // Where plain http:// stays on this computer. Anywhere else the secret would travel unencrypted.
  const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback.has(url.hostname))) {
    throw new InvalidObservabilityExportTarget(
      'The export address must start with https://. http:// is allowed only for localhost, 127.0.0.1 and [::1].',
    );
  }
  if (url.username !== '' || url.password !== '' || /[?#]/.test(endpoint)) {
    throw new InvalidObservabilityExportTarget(
      'The export address must not hold a user name, password, query string or fragment.',
    );
  }
  return url;
}

/** Text the masking rules would change is a secret, not a name or a label. */
function holdsSecret(text: string): boolean {
  return redactSecrets({ input: text }) !== text;
}

/** A pasted key in place of a secret's name would be saved and shown. The error does not repeat it. */
function requireSecretName(credentialRef: string | null): void {
  if (credentialRef !== null && holdsSecret(credentialRef)) {
    throw new InvalidObservabilityExportTarget(
      'A stored secret\'s name looks like the secret itself. Save the key as a secret and give its name here.',
    );
  }
}

function requireSafeHeader(name: string, header: ObservabilityExportHeader): void {
  if (holdsSecret(name)) throw new InvalidObservabilityExportTarget('An export header name looks like a secret.');
  if (!('value' in header)) return requireSecretName(header.credentialRef);
  // The only headers that may be saved with a value: they name a format or a data set, never a
  // sign-in. Every other header may sign in (services use names of their own), so it names a secret.
  const plain = new Set([
    'accept', 'content-type', 'user-agent', 'x-axiom-dataset', 'x-honeycomb-dataset', 'x-scope-orgid',
  ]);
  if (!plain.has(name.toLowerCase()) || holdsSecret(header.value)) {
    throw new InvalidObservabilityExportTarget(
      `The export header "${name}" must name a stored secret instead of holding a value.`,
    );
  }
}

/** Returns the address's host, the only part a status shows. */
export function requireSafeTarget(target: ObservabilityExportTarget): string {
  const url = address(target.endpoint);
  requireSecretName(target.credentialRef);
  for (const [name, header] of Object.entries(target.headers ?? {})) requireSafeHeader(name, header);
  return url.host;
}
